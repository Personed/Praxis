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
});
