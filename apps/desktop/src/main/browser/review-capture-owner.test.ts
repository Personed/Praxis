import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewRunCaptureOwner, ReviewRunCaptureRegistry } from "./review-capture-owner";

const cleanups: string[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function captureRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "modus-review-capture-"));
  cleanups.push(path);
  return path;
}

describe("ReviewRunCaptureOwner", () => {
  it("confirms probe focus with the requested conversation reported by the renderer", async () => {
    const registry = new ReviewRunCaptureRegistry();
    let confirmed = false;
    const observation = registry
      .waitForActiveConversationReport(
        "probe-chat",
        () => {
          registry.recordActiveConversationSwitch("another-chat");
        },
        1000,
      )
      .then(() => {
        confirmed = true;
      });
    await Promise.resolve();
    expect(confirmed).toBe(false);
    registry.recordActiveConversationSwitch("probe-chat");
    await observation;
    expect(confirmed).toBe(true);
  });

  it("structurally preserves the single-window/single-active-conversation premise", () => {
    const shellSource = readFileSync(
      fileURLToPath(new URL("../../../src-tauri/src/lib.rs", import.meta.url)),
      "utf8",
    );
    const shellConfig = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../../src-tauri/tauri.conf.json", import.meta.url)),
        "utf8",
      ),
    ) as { app: { windows: unknown[] } };
    expect(shellSource.match(/WebviewWindowBuilder::new/g)).toHaveLength(1);
    expect(shellSource).toContain('WebviewWindowBuilder::new(app, "main", webview_url)');
    expect(shellConfig.app.windows).toEqual([]);
  });

  it("captures and finalizes artifacts under review-run ownership without visual ownership", async () => {
    const directory = await captureRoot();
    let frames = 0;
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-test-1",
      captureSessionId: "capture-test-1",
      tabId: "tab-test-1",
      conversationId: "conversation-1",
      directory,
      intervalMs: 100,
      frameSource: {
        captureFrame: async () => Buffer.from(`frame-${++frames}`),
      },
    });
    owner.start();
    owner.recordTransition({
      type: "tab_deselected",
      hiddenState: "tab_deselected",
      visibility: "hidden",
    });
    owner.checkpoint("duringHidden", 42);
    await new Promise((resolve) => setTimeout(resolve, 130));
    const result = await owner.finalize("complete_review_run");

    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8"));
    expect(manifest).toMatchObject({
      reviewRunId: "review-run-test-1",
      captureSessionId: "capture-test-1",
      ownerType: "review_run_execution",
      visualComponentOwnsCapture: false,
      viewIsConsumerOnly: true,
      finalizedBeforeRemoval: true,
      stopReason: "complete_review_run",
    });
    expect(manifest.frameCount).toBeGreaterThan(0);
    expect(manifest.checkpoints.duringHidden).toMatchObject({
      observedVisibility: "hidden",
      frameMarker: 42,
    });
    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events[0]).toMatchObject({ type: "capture_started", visibility: "visible" });
    expect(
      events.some((event) => event.type === "tab_deselected" && event.visibility === "hidden"),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "capture_stopped" });
    expect(new Set(events.map((event) => event.reviewRunId))).toEqual(
      new Set(["review-run-test-1"]),
    );
    expect(new Set(events.map((event) => event.captureSessionId))).toEqual(
      new Set(["capture-test-1"]),
    );
  });

  it("marks forced container removal as not finalized before removal", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-container-1",
      captureSessionId: "capture-container-1",
      tabId: "tab-container-1",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();

    const result = await owner.finalize("container_removed");

    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8"));
    expect(manifest).toMatchObject({
      stopReason: "container_removed",
      finalizedBeforeRemoval: false,
      ownerActive: false,
    });
    const events = readFileSync(join(directory, "events.jsonl"), "utf8");
    expect(events).toContain('"type":"capture_stopped"');
    expect(events).toContain('"detail":"container_removed"');
  });

  it("records run-scoped checkpoints through the registry and rejects inactive runs", async () => {
    const directory = await captureRoot();
    const registry = new ReviewRunCaptureRegistry();
    registry.start({
      reviewRunId: "review-run-checkpoint-1",
      captureSessionId: "capture-checkpoint-1",
      tabId: "tab-checkpoint-1",
      conversationId: "conversation-1",
      directory,
      intervalMs: 100,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });

    registry.recordTabTransition(
      "tab-checkpoint-1",
      "native_set_visible_false",
      "native_set_visible_false",
      "hidden",
    );
    registry.checkpointForRun("review-run-checkpoint-1", "duringHidden", 42);
    registry.recordTabTransition("tab-checkpoint-1", "view_shown", undefined, "visible");
    await registry.stopForRun("review-run-checkpoint-1", "complete_review_run");

    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    expect(manifest.checkpoints.duringHidden).toMatchObject({
      observedVisibility: "hidden",
      frameMarker: 42,
    });
    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.find((event) => event.type === "native_set_visible_false")).toMatchObject({
      visibility: "hidden",
      hiddenState: "native_set_visible_false",
    });
    const shown = events.find((event) => event.type === "view_shown");
    expect(shown).toMatchObject({ visibility: "visible" });
    expect(shown).not.toHaveProperty("hiddenState");
    expect(() => registry.checkpointForRun("review-run-checkpoint-1", "afterHidden", 43)).toThrow(
      "ReviewRun capture is not active",
    );
  });

  it("records factual active-conversation switches and resumes without stopping capture", async () => {
    const directory = await captureRoot();
    const registry = new ReviewRunCaptureRegistry();
    registry.start({
      reviewRunId: "review-run-conversation-1",
      captureSessionId: "capture-conversation-1",
      tabId: "tab-conversation-1",
      conversationId: "conversation-1",
      directory,
      intervalMs: 100,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });

    registry.recordActiveConversationSwitch("conversation-2");
    registry.recordActiveConversationSwitch("conversation-2");
    registry.recordActiveConversationSwitch("conversation-1");
    await registry.stopForRun("review-run-conversation-1", "complete_review_run");

    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const transitions = events.filter(
      (event) => event.type === "conversation_switched" || event.type === "conversation_resumed",
    );
    expect(transitions).toHaveLength(2);
    expect(transitions[0]).toMatchObject({
      type: "conversation_switched",
      visibility: "hidden",
      hiddenState: "conversation_switched",
      previousConversationId: "conversation-1",
      nextConversationId: "conversation-2",
      conversationId: "conversation-2",
    });
    expect(transitions[1]).toMatchObject({
      type: "conversation_resumed",
      visibility: "visible",
      previousConversationId: "conversation-2",
      nextConversationId: "conversation-1",
      conversationId: "conversation-1",
    });
    const stopIndex = events.findIndex((event) => event.type === "capture_stopped");
    expect(stopIndex).toBeGreaterThan(events.indexOf(transitions[1]));
  });

  it("fails closed instead of finalizing proof after capture failure", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-test-2",
      captureSessionId: "capture-test-2",
      tabId: "tab-test-2",
      conversationId: "conversation-1",
      directory,
      intervalMs: 100,
      frameSource: {
        captureFrame: async () => {
          throw new Error("cdp detached");
        },
      },
    });
    owner.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await expect(owner.finalize("complete_review_run")).rejects.toThrow(
      "Cannot finalize failed capture",
    );
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    expect(manifest.finalizedBeforeRemoval).toBe(false);
  });
  it("suppresses redundant hidden→hidden transitions so tab_deselected plus native cleanup yields exactly one hidden transition", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-dedup-1",
      captureSessionId: "capture-dedup-1",
      tabId: "tab-dedup-1",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    // visible→hidden registers factually.
    owner.recordTransition({
      type: "tab_deselected",
      hiddenState: "tab_deselected",
      visibility: "hidden",
    });
    // hidden→hidden cleanup noise is suppressed.
    owner.recordTransition({
      type: "native_set_visible_false",
      hiddenState: "native_set_visible_false",
      visibility: "hidden",
    });
    // hidden→visible restore still registers.
    owner.recordTransition({ type: "tab_reselected", visibility: "visible" });
    // visible→hidden native still registers after the restore.
    owner.recordTransition({
      type: "native_set_visible_false",
      hiddenState: "native_set_visible_false",
      visibility: "hidden",
    });
    await owner.finalize("complete_review_run");

    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const transitions = events.filter((event) => event.type !== "frame_captured");
    // Lifecycle events (capture_stopped carries the visibility at stop time)
    // are not visibility transitions.
    const hiddenTransitions = transitions.filter(
      (event) =>
        event.visibility === "hidden" &&
        event.type !== "capture_stopped" &&
        event.type !== "capture_failed",
    );
    expect(transitions.some((event) => event.type === "tab_deselected")).toBe(true);
    // The redundant cleanup transition never became an artifact event.
    expect(events.filter((event) => event.type === "native_set_visible_false")).toHaveLength(1);
    // Exactly one hidden transition in the deselect+cleanup interval sequence:
    // after the restore, the second native hide is a NEW state change.
    expect(hiddenTransitions).toHaveLength(2);
    expect(hiddenTransitions[0].type).toBe("tab_deselected");
    expect(hiddenTransitions[1].type).toBe("native_set_visible_false");
    expect(events.some((event) => event.type === "tab_reselected")).toBe(true);
  });

  it("persists factualConfirmation annotations atomically before finalize and hashes the annotated log in the manifest", async () => {
    const directory = await captureRoot();
    let frames = 0;
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-annotate-1",
      captureSessionId: "capture-annotate-1",
      tabId: "tab-annotate-1",
      conversationId: "conversation-1",
      directory,
      intervalMs: 100,
      frameSource: { captureFrame: async () => Buffer.from(`frame-${++frames}`) },
    });
    owner.start();
    owner.recordTransition({
      type: "native_set_visible_false",
      hiddenState: "native_set_visible_false",
      visibility: "hidden",
    });
    const hiddenSequence = 2;
    owner.annotateHiddenEventConfirmation({
      sequence: hiddenSequence,
      confirmation: {
        mechanism: "probe-independent-observation",
        evidence: { observable: "tab visibility", observation: "isTabVisible(tabId) === false" },
        independentObservable: true,
        confirmed: true,
        reviewRunId: "review-run-annotate-1",
        captureSessionId: "capture-annotate-1",
      },
    });
    // Frames/events after the rewrite keep appending normally.
    owner.recordTransition({ type: "view_shown", visibility: "visible" });
    await new Promise((resolve) => setTimeout(resolve, 130));
    const result = await owner.finalize("complete_review_run");

    const eventsText = readFileSync(join(directory, "events.jsonl"), "utf8");
    const events = eventsText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const annotated = events.find((event) => event.sequence === hiddenSequence);
    expect(annotated).toMatchObject({
      type: "native_set_visible_false",
      visibility: "hidden",
      factualConfirmation: {
        mechanism: "probe-independent-observation",
        evidence: { observable: "tab visibility", observation: "isTabVisible(tabId) === false" },
        independentObservable: true,
        confirmed: true,
        reviewRunId: "review-run-annotate-1",
        captureSessionId: "capture-annotate-1",
      },
    });
    expect(typeof annotated.factualConfirmation.confirmationVideoOffsetMs).toBe("number");
    // No factual field of the original event was altered by the annotation.
    expect(annotated.hiddenState).toBe("native_set_visible_false");
    // No loss/corruption: every event is present exactly once, ordered.
    const types = events.map((event) => event.type);
    expect(types[0]).toBe("capture_started");
    expect(types).toContain("view_shown");
    expect(types.at(-1)).toBe("capture_stopped");
    expect(new Set(events.map((event) => event.sequence)).size).toBe(events.length);
    expect(events.some((event) => event.type === "frame_captured")).toBe(true);
    // Race invariant: annotation happened while frames were in flight, and no
    // line was lost — frame events captured AFTER the annotation are present,
    // sequences are strictly contiguous from 1, and the file is exactly the
    // annotated complete log the manifest hashes.
    const sequences = events.map((event) => event.sequence).sort((a, b) => a - b);
    expect(sequences).toEqual(Array.from({ length: sequences.length }, (_, i) => i + 1));
    const annotatedIndex = events.findIndex((event) => event.sequence === hiddenSequence);
    expect(
      events.some((event, index) => index > annotatedIndex && event.type === "frame_captured"),
    ).toBe(true);
    // The manifest eventLog hash/size correspond to the annotated file.
    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8"));
    const { createHash } = await import("node:crypto");
    const expectedHash = createHash("sha256").update(eventsText).digest("hex");
    expect(manifest.artifacts.eventLog.sha256).toBe(expectedHash);
    expect(manifest.artifacts.eventLog.sizeBytes).toBe(Buffer.byteLength(eventsText));
  });

  it("fails closed on invalid factualConfirmation annotations", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-annotate-2",
      captureSessionId: "capture-annotate-2",
      tabId: "tab-annotate-2",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    owner.recordTransition({
      type: "native_set_visible_false",
      hiddenState: "native_set_visible_false",
      visibility: "hidden",
    });
    const valid = {
      mechanism: "probe-independent-observation",
      evidence: { observable: "tab visibility", observation: "isTabVisible(tabId) === false" },
      independentObservable: true as const,
      confirmed: true as const,
      reviewRunId: "review-run-annotate-2",
      captureSessionId: "capture-annotate-2",
    };
    // Unknown sequence.
    expect(() =>
      owner.annotateHiddenEventConfirmation({ sequence: 99, confirmation: valid }),
    ).toThrow(/No capture event/);
    // Divergent IDs.
    expect(() =>
      owner.annotateHiddenEventConfirmation({
        sequence: 2,
        confirmation: { ...valid, reviewRunId: "other-run" },
      }),
    ).toThrow(/diverge/);
    // Incomplete/unconfirmed.
    expect(() =>
      owner.annotateHiddenEventConfirmation({
        sequence: 2,
        confirmation: { ...valid, confirmed: false as never },
      }),
    ).toThrow(/incomplete or not confirmed/);
    expect(() =>
      owner.annotateHiddenEventConfirmation({
        sequence: 2,
        confirmation: { ...valid, independentObservable: false as never },
      }),
    ).toThrow(/incomplete or not confirmed/);
    // Non-hidden events cannot be annotated: capture_started is visible.
    expect(() =>
      owner.annotateHiddenEventConfirmation({ sequence: 1, confirmation: valid }),
    ).toThrow(/hidden transition/);
    // First valid annotation succeeds; overwrite is rejected.
    owner.annotateHiddenEventConfirmation({ sequence: 2, confirmation: valid });
    expect(() =>
      owner.annotateHiddenEventConfirmation({ sequence: 2, confirmation: valid }),
    ).toThrow(/overwritten/);
    await owner.finalize("complete_review_run");
    // After finalize the API fails closed.
    expect(() =>
      owner.annotateHiddenEventConfirmation({ sequence: 2, confirmation: valid }),
    ).toThrow(/after finalize/);
  });
  it("annotates exactly the deduplicated tab_deselected hidden event and persists it before finalize", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-dedup-annotate",
      captureSessionId: "capture-dedup-annotate",
      tabId: "tab-dedup-annotate",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    owner.recordTransition({
      type: "tab_deselected",
      hiddenState: "tab_deselected",
      visibility: "hidden",
    });
    // Redundant cleanup suppressed — the only hidden event is tab_deselected at sequence 2.
    owner.recordTransition({
      type: "native_set_visible_false",
      hiddenState: "native_set_visible_false",
      visibility: "hidden",
    });
    owner.annotateHiddenEventConfirmation({
      sequence: 2,
      confirmation: {
        mechanism: "deselect_hosting_tab_factually",
        evidence: {
          observable: "host active tab identity",
          observation: "getActiveTabId(workspaceId) === controlTabId",
        },
        independentObservable: true,
        confirmed: true,
        reviewRunId: "review-run-dedup-annotate",
        captureSessionId: "capture-dedup-annotate",
        reference: { eventType: "tab_deselected", sequence: 2 },
      },
    });
    owner.recordTransition({ type: "tab_reselected", visibility: "visible" });
    await owner.finalize("complete_review_run");

    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const hiddenTransitions = events.filter(
      (event) =>
        event.visibility === "hidden" &&
        !["frame_captured", "capture_stopped", "capture_failed"].includes(event.type),
    );
    expect(hiddenTransitions).toHaveLength(1);
    expect(hiddenTransitions[0]).toMatchObject({
      type: "tab_deselected",
      factualConfirmation: {
        mechanism: "deselect_hosting_tab_factually",
        confirmed: true,
        independentObservable: true,
      },
    });
    // The annotation landed in the artifact BEFORE finalize: capture_stopped
    // is later in sequence and the restore line carries no annotation.
    const reselected = events.find((event) => event.type === "tab_reselected");
    expect(reselected.factualConfirmation).toBeUndefined();
    expect(events.at(-1).type).toBe("capture_stopped");
  });
  it("bounds finalize when a frame capture never settles and fails closed instead of hanging", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-hang",
      captureSessionId: "capture-hang",
      tabId: "tab-hang",
      conversationId: "conversation-1",
      directory,
      finalizeDrainTimeoutMs: 80,
      frameSource: {
        // The pathological run-49030871034 case: capturePage never settles.
        captureFrame: () => new Promise<Buffer>(() => {}),
      },
    });
    owner.start();
    // Let the in-flight capture actually begin before stopping: a capture
    // that never started correctly no-ops after the stop boundary — the
    // pathological case is a capturePage promise already pending forever.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const startedAt = Date.now();
    await expect(owner.finalize("cancel_review_run")).rejects.toThrow(/timed out fail-closed/);
    // The bounded wait caps finalization far below any permanent hang.
    expect(Date.now() - startedAt).toBeLessThan(5_000);

    // Timeout records capture_failed and writes NON-final artifacts — never
    // a successful proof manifest.
    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const types = events.map((event) => event.type);
    expect(types).toContain("capture_stopped");
    expect(types).toContain("capture_failed");
    expect(types.indexOf("capture_stopped")).toBeLessThan(types.indexOf("capture_failed"));
    const failed = events.find((event) => event.type === "capture_failed");
    expect(failed.detail).toContain("did not settle within 80ms");
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    expect(manifest.finalizedBeforeRemoval).toBe(false);

    // A failed capture can never be proof-finalized afterwards.
    await expect(owner.finalize("cancel_review_run")).rejects.toThrow(
      /Cannot finalize failed capture as proof/,
    );
  });

  it("prevents any frame write when the hung capture settles after the finalize timeout", async () => {
    const directory = await captureRoot();
    let releaseFrame: ((frame: Buffer) => void) | undefined;
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-late",
      captureSessionId: "capture-late",
      tabId: "tab-late",
      conversationId: "conversation-1",
      directory,
      finalizeDrainTimeoutMs: 60,
      frameSource: {
        captureFrame: () =>
          new Promise<Buffer>((resolve) => {
            releaseFrame = resolve;
          }),
      },
    });
    owner.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(owner.finalize("cancel_review_run")).rejects.toThrow(/timed out fail-closed/);
    const indexBefore = readFileSync(join(directory, "frames", "index.jsonl"), "utf8");
    const eventsBefore = readFileSync(join(directory, "events.jsonl"), "utf8");

    // The underlying frame is never cancelled — but when it finally settles,
    // owner state already prevents additional frame writes or event records.
    releaseFrame?.(Buffer.from("late-frame"));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(readFileSync(join(directory, "frames", "index.jsonl"), "utf8")).toBe(indexBefore);
    expect(readFileSync(join(directory, "events.jsonl"), "utf8")).toBe(eventsBefore);
  });

  it("finalizes exactly when the chain settles within the bound", async () => {
    const directory = await captureRoot();
    let frames = 0;
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-bounded-ok",
      captureSessionId: "capture-bounded-ok",
      tabId: "tab-bounded-ok",
      conversationId: "conversation-1",
      directory,
      finalizeDrainTimeoutMs: 500,
      intervalMs: 100,
      frameSource: {
        captureFrame: async () => Buffer.from(`frame-${++frames}`),
      },
    });
    owner.start();
    await new Promise((resolve) => setTimeout(resolve, 130));
    const result = await owner.finalize("complete_review_run");
    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8"));
    expect(manifest.finalizedBeforeRemoval).toBe(true);
    expect(manifest.frameCount).toBeGreaterThan(0);
    const events = readFileSync(join(directory, "events.jsonl"), "utf8");
    expect(events).not.toContain("capture_failed");
  });

  it("returns the same in-flight finalization to concurrent finalize callers", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-concurrent",
      captureSessionId: "capture-concurrent",
      tabId: "tab-concurrent",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    const [first, second] = await Promise.all([
      owner.finalize("complete_review_run"),
      owner.finalize("complete_review_run"),
    ]);
    expect(first.manifestPath).toBe(second.manifestPath);
  });

  it("fails closed instead of proof when a capture rejects during the finalize drain", async () => {
    const directory = await captureRoot();
    let rejectCapture: ((error: Error) => void) | undefined;
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-drain-error",
      captureSessionId: "capture-drain-error",
      tabId: "tab-drain-error",
      conversationId: "conversation-1",
      directory,
      finalizeDrainTimeoutMs: 500,
      frameSource: {
        captureFrame: () =>
          new Promise<Buffer>((_resolve, reject) => {
            rejectCapture = reject;
          }),
      },
    });
    owner.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const finalizing = owner.finalize("complete_review_run");
    // The capture error happens DURING the drain: it must never convert to proof.
    rejectCapture?.(new Error("capturePage target crashed"));
    await expect(finalizing).rejects.toThrow(/fail/i);
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    expect(manifest.finalizedBeforeRemoval).toBe(false);
    const events = readFileSync(join(directory, "events.jsonl"), "utf8");
    expect(events).toContain("capture_failed");
  });

  it("does not duplicate capture_stopped under concurrent finalize calls", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-no-dup",
      captureSessionId: "capture-no-dup",
      tabId: "tab-no-dup",
      conversationId: "conversation-1",
      directory,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    await Promise.all([
      owner.finalize("complete_review_run"),
      owner.finalize("complete_review_run"),
      owner.finalize("complete_review_run"),
    ]);
    const events = readFileSync(join(directory, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.type === "capture_stopped")).toHaveLength(1);
    // A repeat finalize after success returns the existing manifest without new writes.
    const eventsText = readFileSync(join(directory, "events.jsonl"), "utf8");
    const again = await owner.finalize("complete_review_run");
    expect(again.manifestPath).toBe(join(directory, "manifest.json"));
    expect(readFileSync(join(directory, "events.jsonl"), "utf8")).toBe(eventsText);
  });

  it("does not wait the full drain bound on the success path", async () => {
    const directory = await captureRoot();
    const owner = new ReviewRunCaptureOwner({
      reviewRunId: "review-run-fast",
      captureSessionId: "capture-fast",
      tabId: "tab-fast",
      conversationId: "conversation-1",
      directory,
      finalizeDrainTimeoutMs: 5_000,
      frameSource: { captureFrame: async () => Buffer.from("frame") },
    });
    owner.start();
    const startedAt = Date.now();
    await owner.finalize("complete_review_run");
    // Success returns as soon as the chain settles — no artificial wait for
    // the full timeout bound.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });
});
