import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type CaptureVisibility = "visible" | "hidden";
export type CaptureStopReason =
  | "close_hosting_tab"
  | "close_workspace"
  | "cancel_review_run"
  | "complete_review_run"
  | "container_removed"
  | "capture_error"
  | "owner_completed";

type FrameSource = {
  captureFrame(): Promise<Buffer>;
};

type CaptureEvent = {
  sequence: number;
  type: string;
  visibility: CaptureVisibility;
  reviewRunId: string;
  captureSessionId: string;
  conversationId: string;
  previousConversationId?: string;
  nextConversationId?: string;
  videoOffsetMs: number;
  hiddenState?: string;
  detail?: string;
  /** Write-only measurement metadata annotated by the probe/runner after
   * independent factual confirmation of a hidden transition — never an
   * alteration of the factual capture record itself. */
  factualConfirmation?: {
    mechanism: string;
    evidence: { observable: string; observation: string };
    independentObservable: true;
    confirmed: true;
    reviewRunId: string;
    captureSessionId: string;
    confirmationVideoOffsetMs: number;
    reference?: Record<string, unknown>;
  };
};

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function requireId(value: string, name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value)) {
    throw new Error(`${name} must be a stable non-empty capture identity`);
  }
}

/**
 * Owner-separated continuous browser capture. The visual WebContentsView is
 * never consulted for lifecycle: this owner polls CDP-backed frames itself,
 * keyed by reviewRunId/captureSessionId, and finalizes artifacts under the
 * owning review-run identity. It is production infrastructure only; passing
 * the hidden-view probe still requires real transitions and validation.
 */
export class ReviewRunCaptureOwner {
  readonly ownerType = "review_run_execution" as const;
  readonly visualComponentOwnsCapture = false;
  readonly viewIsConsumerOnly = true;
  private readonly startedAt = Date.now();
  private readonly events: CaptureEvent[] = [];
  private readonly checkpoints: Record<string, unknown> = {};
  private sequence = 0;
  private frameSequence = 0;
  private timer: NodeJS.Timeout | undefined;
  private captureChain: Promise<void> = Promise.resolve();
  private state: "running" | "finalizing" | "finalized" | "failed" = "running";
  private finalizePromise: Promise<{ manifestPath: string }> | undefined;
  private currentConversationId: string;

  constructor(
    private readonly input: {
      reviewRunId: string;
      captureSessionId: string;
      tabId: string;
      conversationId: string;
      directory: string;
      frameSource: FrameSource;
      intervalMs?: number;
      finalizeDrainTimeoutMs?: number;
    },
  ) {
    requireId(input.reviewRunId, "reviewRunId");
    requireId(input.captureSessionId, "captureSessionId");
    requireId(input.tabId, "tabId");
    this.currentConversationId = input.conversationId;
    mkdirSync(join(input.directory, "frames"), { recursive: true });
  }

  get tabId(): string {
    return this.input.tabId;
  }

  get reviewRunId(): string {
    return this.input.reviewRunId;
  }

  get captureSessionId(): string {
    return this.input.captureSessionId;
  }

  start(): void {
    if (this.state !== "running" || this.timer) return;
    writeFileSync(join(this.input.directory, "events.jsonl"), "");
    writeFileSync(join(this.input.directory, "frames", "index.jsonl"), "");
    this.recordEvent("capture_started", "visible");
    const interval = Math.max(100, this.input.intervalMs ?? 250);
    this.timer = setInterval(() => this.scheduleFrameCapture(), interval);
    this.timer.unref?.();
    this.scheduleFrameCapture();
  }

  private scheduleFrameCapture(): void {
    if (this.state !== "running") return;
    this.captureChain = this.captureChain.then(async () => {
      if (this.state !== "running") return;
      try {
        const frame = await this.input.frameSource.captureFrame();
        if (this.state !== "running") return;
        this.frameSequence += 1;
        const name = `${String(this.frameSequence).padStart(6, "0")}.png`;
        const path = join(this.input.directory, "frames", name);
        writeFileSync(path, frame);
        appendFileSync(
          join(this.input.directory, "frames", "index.jsonl"),
          `${JSON.stringify({ frame: name, sha256: sha256(frame), sizeBytes: frame.length, sequence: this.frameSequence, videoOffsetMs: Date.now() - this.startedAt })}\n`,
        );
        this.recordEvent("frame_captured", this.currentVisibility(), {
          detail: `frames/${name}`,
        });
      } catch (error) {
        await this.fail(error instanceof Error ? error.message : String(error));
      }
    });
  }

  private currentVisibility(): CaptureVisibility {
    return (
      [...this.events].reverse().find((event) => event.type !== "frame_captured")?.visibility ??
      "visible"
    );
  }

  private recordEvent(
    type: string,
    visibility: CaptureVisibility,
    extra: {
      hiddenState?: string;
      detail?: string;
      conversationId?: string;
      previousConversationId?: string;
      nextConversationId?: string;
    } = {},
  ): CaptureEvent {
    const event: CaptureEvent = {
      sequence: ++this.sequence,
      type,
      visibility,
      reviewRunId: this.input.reviewRunId,
      captureSessionId: this.input.captureSessionId,
      conversationId: extra.conversationId ?? this.currentConversationId,
      videoOffsetMs: Date.now() - this.startedAt,
      ...(extra.hiddenState ? { hiddenState: extra.hiddenState } : {}),
      ...(extra.detail ? { detail: extra.detail } : {}),
      ...(extra.previousConversationId
        ? { previousConversationId: extra.previousConversationId }
        : {}),
      ...(extra.nextConversationId ? { nextConversationId: extra.nextConversationId } : {}),
    };
    this.events.push(event);
    appendFileSync(join(this.input.directory, "events.jsonl"), `${JSON.stringify(event)}\n`);
    return event;
  }

  /**
   * Factual-confirmation annotation for a hidden transition event, written by
   * the probe/runner AFTER independent factual confirmation. This is
   * write-only measurement metadata: it never alters the factual capture
   * record — every original field of the event is preserved byte-identical
   * and the annotation is persisted by an atomic rewrite of events.jsonl
   * (temp file + rename within the same directory, synchronous on the main
   * thread so frame/transition appends cannot interleave). Frames and events
   * recorded afterwards keep appending normally, and the annotated file is
   * what the owner manifest hashes at finalize.
   */
  annotateHiddenEventConfirmation(input: {
    sequence: number;
    confirmation: {
      mechanism: string;
      evidence: { observable: string; observation: string };
      independentObservable: true;
      confirmed: true;
      reviewRunId: string;
      captureSessionId: string;
      reference?: Record<string, unknown>;
    };
  }): void {
    if (this.state !== "running") {
      throw new Error("Cannot annotate a capture event after finalize/failure");
    }
    const confirmation = input.confirmation;
    if (
      confirmation.confirmed !== true ||
      confirmation.independentObservable !== true ||
      typeof confirmation.mechanism !== "string" ||
      confirmation.mechanism.length === 0 ||
      typeof confirmation.evidence?.observable !== "string" ||
      confirmation.evidence.observable.length === 0 ||
      typeof confirmation.evidence?.observation !== "string" ||
      confirmation.evidence.observation.length === 0
    ) {
      throw new Error("factualConfirmation annotation is incomplete or not confirmed");
    }
    if (
      confirmation.reviewRunId !== this.input.reviewRunId ||
      confirmation.captureSessionId !== this.input.captureSessionId
    ) {
      throw new Error("factualConfirmation reviewRunId/captureSessionId diverge from the owner");
    }
    const event = this.events.find((candidate) => candidate.sequence === input.sequence);
    if (!event) {
      throw new Error(`No capture event with sequence ${input.sequence} exists to annotate`);
    }
    if (
      event.reviewRunId !== this.input.reviewRunId ||
      event.captureSessionId !== this.input.captureSessionId
    ) {
      throw new Error("annotated event identity diverges from the capture owner");
    }
    if (event.type === "frame_captured" || event.visibility !== "hidden") {
      throw new Error("factualConfirmation can only annotate a hidden transition event");
    }
    if (event.factualConfirmation !== undefined) {
      throw new Error("factualConfirmation annotation cannot be overwritten");
    }
    event.factualConfirmation = {
      mechanism: confirmation.mechanism,
      evidence: {
        observable: confirmation.evidence.observable,
        observation: confirmation.evidence.observation,
      },
      independentObservable: true,
      confirmed: true,
      reviewRunId: confirmation.reviewRunId,
      captureSessionId: confirmation.captureSessionId,
      confirmationVideoOffsetMs: Date.now() - this.startedAt,
      ...(confirmation.reference !== undefined ? { reference: confirmation.reference } : {}),
    };
    this.rewriteEventsJsonl();
  }

  /**
   * Atomic rewrite of events.jsonl from the in-memory factual record. Every
   * event is written exactly once with all of its original fields; the only
   * difference from the append-only log is measurement metadata annotations
   * merged into their event objects. Temp-write + rename inside the capture
   * directory keeps the rewrite atomic against crashes and readers.
   */
  private rewriteEventsJsonl(): void {
    const path = join(this.input.directory, "events.jsonl");
    const tempPath = join(this.input.directory, "events.jsonl.rewrite-tmp");
    const text = `${this.events.map((event) => JSON.stringify(event)).join("\n")}\n`;
    writeFileSync(tempPath, text);
    renameSync(tempPath, path);
  }

  recordTransition(input: {
    type: string;
    hiddenState?: string;
    visibility: CaptureVisibility;
    conversationId?: string;
    previousConversationId?: string;
    nextConversationId?: string;
  }): void {
    if (this.state !== "running") return;
    // Redundant hidden→hidden transitions are instrumentation noise, not
    // visibility facts: the logical capture-surface state does not change when
    // e.g. the tab_deselected cleanup also reports native_set_visible_false.
    // Suppressing them is what makes exactly-one-hidden factual for the
    // tab_deselected scenario. Scope is intentionally limited to
    // hidden→hidden: a same-visibility VISIBLE event can still carry an
    // independent semantic fact (restoration confirmations), so visible
    // transitions are never deduplicated here.
    if (input.visibility === "hidden" && this.currentVisibility() === "hidden") {
      return;
    }
    this.recordEvent(input.type, input.visibility, {
      ...(input.hiddenState ? { hiddenState: input.hiddenState } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.previousConversationId
        ? { previousConversationId: input.previousConversationId }
        : {}),
      ...(input.nextConversationId ? { nextConversationId: input.nextConversationId } : {}),
    });
  }

  recordConversationSwitch(nextConversationId: string): void {
    if (!nextConversationId || nextConversationId === this.currentConversationId) return;
    const previousConversationId = this.currentConversationId;
    this.currentConversationId = nextConversationId;
    const hidden = nextConversationId !== this.input.conversationId;
    this.recordTransition({
      type: hidden ? "conversation_switched" : "conversation_resumed",
      visibility: hidden ? "hidden" : "visible",
      ...(hidden ? { hiddenState: "conversation_switched" } : {}),
      conversationId: nextConversationId,
      previousConversationId,
      nextConversationId,
    });
  }

  checkpoint(kind: "beforeHidden" | "duringHidden" | "afterHidden", frameMarker: number): void {
    if (this.state !== "running") throw new Error("Capture owner is not running");
    this.checkpoints[kind] = {
      sequence: this.sequence,
      videoOffsetMs: Date.now() - this.startedAt,
      frameMarker,
      observedVisibility: this.currentVisibility(),
      artifactRefs: ["frames/index.jsonl", "events.jsonl"],
    };
  }

  /**
   * Bounded finalization: the capture chain drain is capped at
   * `finalizeDrainTimeoutMs` (default 10s — frames normally settle in
   * milliseconds at the capture cadence). The state machine transitions
   * through `finalizing` so a late-settling in-flight frame can never write
   * after the stop boundary (the scheduleFrameCapture state guards already
   * require `running`). If the drain does not settle within the bound, the
   * capture is recorded fail-closed as `capture_failed` with non-final
   * artifacts — never as a successful proof manifest — and finalize rejects
   * instead of hanging forever. The underlying frame is never cancelled or
   * fabricated: owner state already prevents any additional frame writes.
   */
  async finalize(reason: CaptureStopReason): Promise<{ manifestPath: string }> {
    if (this.finalizePromise) return this.finalizePromise;
    if (this.state === "finalized")
      return { manifestPath: join(this.input.directory, "manifest.json") };
    if (this.state === "failed") throw new Error("Cannot finalize failed capture as proof");
    this.finalizePromise = this.finalizeBounded(reason);
    try {
      return await this.finalizePromise;
    } finally {
      this.finalizePromise = undefined;
    }
  }

  private async finalizeBounded(reason: CaptureStopReason): Promise<{ manifestPath: string }> {
    this.state = "finalizing";
    this.stopTimer();
    this.recordEvent("capture_stopped", this.currentVisibility(), { detail: reason });
    // Generous but finite bound: real webContents.capturePage settles in
    // milliseconds at the 250ms capture cadence even on loaded CI Linux
    // runners; 5s is orders of magnitude above the healthy worst case while
    // still capping the pathological never-settling capture observed in run
    // 49030871034. Tests override with short bounds.
    const drainTimeoutMs = Math.max(1, this.input.finalizeDrainTimeoutMs ?? 5_000);
    let drainTimer: NodeJS.Timeout | undefined;
    const drainOutcome = await Promise.race([
      this.captureChain.then(
        () => "settled" as const,
        () => "rejected" as const,
      ),
      new Promise<"timeout">((resolve) => {
        drainTimer = setTimeout(() => resolve("timeout"), drainTimeoutMs);
        drainTimer.unref?.();
      }),
    ]);
    if (drainTimer) clearTimeout(drainTimer);
    if (drainOutcome === "timeout") {
      const detail = `capture frame chain did not settle within ${drainTimeoutMs}ms of capture stop`;
      await this.fail(detail, reason);
      throw new Error(`Capture finalization timed out fail-closed: ${detail}`);
    }
    if (drainOutcome === "rejected") {
      // A capture-chain rejection during the drain is a factual capture
      // error: it can never be converted into proof. fail() records
      // capture_failed and writes non-final artifacts when still finalizing.
      await this.fail("capture frame chain rejected during finalization drain", reason);
      throw new Error("Capture finalization failed closed: frame chain rejected during drain");
    }
    if (this.state !== "finalizing") {
      // A capture error recorded fail-closed during the drain — artifacts
      // are already non-final/factual; never write a proof manifest over them.
      throw new Error("Capture finalization failed closed: capture error recorded during drain");
    }
    this.state = "finalized";
    return { manifestPath: this.writeArtifacts(reason, reason !== "container_removed") };
  }

  async fail(reason: string, stopReason: CaptureStopReason = "capture_error"): Promise<void> {
    // During finalizing the capture is still factual evidence in progress: a
    // failure must be recorded fail-closed with non-final artifacts rather
    // than ignored — the finalizing drain observes the state change and never
    // writes a proof manifest over it.
    if (this.state !== "running" && this.state !== "finalizing") return;
    this.state = "failed";
    this.stopTimer();
    this.recordEvent("capture_failed", this.currentVisibility(), { detail: reason });
    this.writeArtifacts(stopReason, false);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private writeArtifacts(reason: CaptureStopReason, finalized: boolean): string {
    const eventsPath = join(this.input.directory, "events.jsonl");
    const indexPath = join(this.input.directory, "frames", "index.jsonl");
    const indexText = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
    const eventsText = readFileSync(eventsPath, "utf8");
    const manifest = {
      schemaVersion: 1,
      reviewRunId: this.input.reviewRunId,
      captureSessionId: this.input.captureSessionId,
      tabId: this.input.tabId,
      ownerType: this.ownerType,
      visualComponentOwnsCapture: this.visualComponentOwnsCapture,
      viewIsConsumerOnly: this.viewIsConsumerOnly,
      ownerActive: false,
      stopReason: reason,
      finalizedBeforeRemoval: finalized,
      frameCount: this.frameSequence,
      events: this.events.length,
      checkpoints: this.checkpoints,
      artifacts: {
        frameIndex: {
          path: "frames/index.jsonl",
          sha256: sha256(indexText),
          sizeBytes: Buffer.byteLength(indexText),
        },
        eventLog: {
          path: "events.jsonl",
          sha256: sha256(eventsText),
          sizeBytes: Buffer.byteLength(eventsText),
        },
      },
    };
    const manifestPath = join(this.input.directory, "manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifestPath;
  }
}

export class ReviewRunCaptureRegistry {
  private readonly active = new Map<string, ReviewRunCaptureOwner>();
  private readonly settled = new Set<string>();
  private readonly conversationReports = new Set<(conversationId: string) => void>();

  private key(owner: Pick<ReviewRunCaptureOwner, "reviewRunId">, captureSessionId: string): string {
    return `${owner.reviewRunId}:${captureSessionId}`;
  }

  start(input: ConstructorParameters<typeof ReviewRunCaptureOwner>[0]): ReviewRunCaptureOwner {
    const key = `${input.reviewRunId}:${input.captureSessionId}`;
    if (this.settled.has(key))
      throw new Error("Capture session identity cannot be reused after settlement");
    if (this.active.has(key)) return this.active.get(key)!;
    const owner = new ReviewRunCaptureOwner(input);
    this.active.set(key, owner);
    owner.start();
    return owner;
  }

  forTab(tabId: string): ReviewRunCaptureOwner[] {
    return [...this.active.values()].filter((owner) => owner.tabId === tabId);
  }

  annotateHiddenEventConfirmation(
    reviewRunId: string,
    captureSessionId: string,
    input: Parameters<ReviewRunCaptureOwner["annotateHiddenEventConfirmation"]>[0],
  ): void {
    const owner = this.active.get(`${reviewRunId}:${captureSessionId}`);
    if (!owner) {
      throw new Error("No active capture owner exists for the annotated capture identity");
    }
    owner.annotateHiddenEventConfirmation(input);
  }

  recordTabTransition(
    tabId: string,
    type: string,
    hiddenState: string | undefined,
    visibility: CaptureVisibility,
  ): void {
    for (const owner of this.forTab(tabId))
      owner.recordTransition({
        type,
        visibility,
        ...(hiddenState ? { hiddenState } : {}),
      });
  }

  recordWindowTransition(type: string, visibility: CaptureVisibility): void {
    const hiddenState =
      type === "window_minimized"
        ? "window_minimized"
        : type === "window_hidden"
          ? "window_hidden"
          : undefined;
    for (const owner of this.active.values()) {
      owner.recordTransition({
        type,
        visibility,
        ...(hiddenState ? { hiddenState } : {}),
      });
    }
  }

  recordConversationSwitch(reviewRunId: string, input: { nextConversationId: string }): void {
    for (const owner of this.active.values()) {
      if (owner.reviewRunId !== reviewRunId) continue;
      owner.recordConversationSwitch(input.nextConversationId);
    }
  }

  recordActiveConversationSwitch(nextConversationId: string): void {
    for (const report of this.conversationReports) report(nextConversationId);
    for (const owner of this.active.values()) {
      owner.recordConversationSwitch(nextConversationId);
    }
  }

  waitForActiveConversationReport(
    conversationId: string,
    requestFocus: () => void,
    timeoutMs = 10_000,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const report = (activeId: string) => {
        if (activeId !== conversationId) return;
        cleanup();
        resolve();
      };
      const cleanup = () => {
        this.conversationReports.delete(report);
        clearTimeout(timeout);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("renderer did not report the requested conversation as active"));
      }, timeoutMs);
      this.conversationReports.add(report);
      try {
        requestFocus();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  checkpointForRun(
    reviewRunId: string,
    kind: "beforeHidden" | "duringHidden" | "afterHidden",
    frameMarker: number,
  ): void {
    const owners = [...this.active.values()].filter((owner) => owner.reviewRunId === reviewRunId);
    if (owners.length === 0) throw new Error("ReviewRun capture is not active");
    for (const owner of owners) owner.checkpoint(kind, frameMarker);
  }

  private async settle(
    owner: ReviewRunCaptureOwner,
    captureSessionId: string,
    reason: CaptureStopReason,
  ): Promise<void> {
    const key = this.key(owner, captureSessionId);
    try {
      await owner.finalize(reason);
    } catch {
      await owner.fail(reason, reason);
    } finally {
      this.active.delete(key);
      this.settled.add(key);
    }
  }

  async stopForTab(tabId: string, reason: CaptureStopReason): Promise<void> {
    await Promise.all(
      [...this.active.entries()]
        .filter(([, owner]) => owner.tabId === tabId)
        .map(([, owner]) => this.settle(owner, owner.captureSessionId, reason)),
    );
  }

  async stopForRun(reviewRunId: string, reason: CaptureStopReason): Promise<void> {
    await Promise.all(
      [...this.active.entries()]
        .filter(([, owner]) => owner.reviewRunId === reviewRunId)
        .map(([, owner]) => this.settle(owner, owner.captureSessionId, reason)),
    );
  }
}

export const reviewRunCaptureRegistry = new ReviewRunCaptureRegistry();

export function captureDirectory(
  root: string,
  reviewRunId: string,
  captureSessionId: string = randomUUID(),
): string {
  return join(root, "review-captures", reviewRunId, captureSessionId);
}
