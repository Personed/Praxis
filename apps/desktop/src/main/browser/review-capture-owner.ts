import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  private state: "running" | "finalized" | "failed" = "running";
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

  recordTransition(input: {
    type: string;
    hiddenState?: string;
    visibility: CaptureVisibility;
    conversationId?: string;
    previousConversationId?: string;
    nextConversationId?: string;
  }): void {
    if (this.state !== "running") return;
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

  async finalize(reason: CaptureStopReason): Promise<{ manifestPath: string }> {
    if (this.state === "finalized")
      return { manifestPath: join(this.input.directory, "manifest.json") };
    if (this.state === "failed") throw new Error("Cannot finalize failed capture as proof");
    this.state = "finalized";
    this.stopTimer();
    this.recordEvent("capture_stopped", this.currentVisibility(), { detail: reason });
    await this.captureChain.catch(() => undefined);
    return { manifestPath: this.writeArtifacts(reason, reason !== "container_removed") };
  }

  async fail(reason: string, stopReason: CaptureStopReason = "capture_error"): Promise<void> {
    if (this.state !== "running") return;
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
