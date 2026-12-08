import type { Debugger, WebContents } from "electron";
import { browserDebugLog } from "../debug";
import type { CdpRustDecision, CdpRustDecisionInput } from "./cdp-policy-reverse";
import { projectCdpEvent, type RedactedCdpEvent } from "./events";

/**
 * Thin owner of a WebContents' Chrome DevTools Protocol connection.
 *
 * Every page interaction in the browser (snapshot, input, screenshot, network,
 * dialogs) flows through a single `debugger.attach`. The session also turns on
 * flat-mode auto-attach so cross-origin (out-of-process) iframes surface as
 * child sessions — that is what lets the agent see and drive content inside
 * iframes (e.g. cookie-consent banners) that a plain `querySelectorAll` in the
 * top document can never reach.
 *
 * Electron's `debugger` already correlates command/response promises for us, so
 * this class only multiplexes the unsolicited *event* stream
 * (`Network.*`, `Page.javascriptDialogOpening`, `Target.attachedToTarget`, …)
 * to registered handlers.
 */

type CdpParams = Record<string, unknown>;

export type CdpEventHandler = (params: CdpParams, sessionId: string | undefined) => void;
export type CdpAdmissionTelemetry = {
  decision: "allow" | "deny";
  method: string;
  reason: string;
  tabId?: string;
  targetId?: string;
  sessionId?: string;
  rootSessionId?: string;
  protocolVersion?: string;
  toolName?: string;
  agentSessionId?: string;
  at: string;
};

export type CdpAgentCallContext = {
  tabId: string;
  toolName?: string;
  agentSessionId?: string;
};

type ModusDebuggerExtensions = {
  modusTargetContext?: () => { targetId?: string | null; rootSessionId?: string | null } | null;
  modusBrowserVersion?: () => Promise<string | null>;
  modusAttachReady?: () => Promise<void>;
};

export type CdpAdmissionDecider = (
  input: CdpRustDecisionInput,
  signal?: AbortSignal,
) => Promise<CdpRustDecision>;

async function productionRustAdmissionDecider(
  input: CdpRustDecisionInput,
  signal?: AbortSignal,
): Promise<CdpRustDecision> {
  const { decideCdpInputWithRust } = await import("./cdp-policy-reverse");
  return await decideCdpInputWithRust(input, signal);
}

class CdpAdmissionError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CdpAdmissionError";
  }
}

const ROOT_DOMAINS = ["Page", "DOM", "Runtime", "Network"] as const;
const MAX_REDACTED_EVENTS = 500;
const MAX_ADMISSION_TELEMETRY = 500;

const IFRAME_AUTO_ATTACH: CdpParams = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: "iframe", exclude: false }],
};

function readPositiveEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Upper bound on a single CDP command's response (like Puppeteer's
 * `protocolTimeout` / Codex's in-app-browser 20s `sendCommand` wrapper). Without
 * it, a command whose reply never arrives — the page navigated and the target
 * detached, a tab was discarded, a dialog wedged the renderer — hangs `await`
 * forever and freezes the whole agent run. Env-overridable for heavy pages.
 */
const CDP_COMMAND_TIMEOUT_MS = readPositiveEnv("MODUS_CDP_TIMEOUT_MS", 25_000);
/** Shorter bound for fire-and-forget domain enable / auto-attach bookkeeping. */
const CDP_ENABLE_TIMEOUT_MS = readPositiveEnv("MODUS_CDP_ENABLE_TIMEOUT_MS", 5_000);

function abortError(): Error {
  const error = new Error("CDP command aborted.");
  error.name = "AbortError";
  return error;
}

export class CdpSession {
  private readonly debug: Debugger & ModusDebuggerExtensions;
  private attached = false;
  private listenersBound = false;
  private readonly handlers = new Map<string, Set<CdpEventHandler>>();
  private readonly redactedEvents: RedactedCdpEvent[] = [];
  private readonly admissionTelemetry: CdpAdmissionTelemetry[] = [];
  /** Child iframe sessionId → its CDP frameId (== targetId for OOPIFs). */
  private readonly childFrames = new Map<string, string>();
  /** Reject callbacks for in-flight commands, so a detach can fail them fast. */
  private readonly inflight = new Set<(error: Error) => void>();

  constructor(
    webContents: WebContents,
    private readonly decideAdmission: CdpAdmissionDecider = productionRustAdmissionDecider,
  ) {
    this.debug = webContents.debugger as Debugger & ModusDebuggerExtensions;
  }

  get isAttached(): boolean {
    return this.attached && this.debug.isAttached();
  }

  private inflightAttach: Promise<void> | null = null;

  /** Attach (idempotent) and enable the domains the browser tools rely on.
   * Concurrent callers share one in-flight attach: without this serialization
   * a second ensureAttached could observe `attached = true` (set before
   * domain enablement) and return before enableRoot completes, so every
   * readiness consumer would race the very enablement it depends on. */
  async attach(): Promise<void> {
    if (this.inflightAttach) return this.inflightAttach;
    const run = (async () => {
      if (!this.debug.isAttached()) {
        try {
          this.debug.attach("1.3");
        } catch (error) {
          browserDebugLog("cdp", "debugger.attach FAILED", String(error));
          throw error;
        }
      }
      this.bindListeners();
      // Remote transports attach asynchronously (their debugger.attach only
      // starts the attach fire-and-forget), so before enabling any domain we
      // must wait for the real transport readiness the debugger exposes. On
      // the native electron transport no hook exists and attach is already
      // synchronous. Without this barrier every enable command is sent before
      // the session exists, fails, and gets swallowed — leaving a session
      // marked ready whose domains were never enabled.
      await this.debug.modusAttachReady?.();
      await this.enableRoot();
      // Readiness means attach AND domain enablement: the flag flips only
      // after enableRoot so a concurrent ensureAttached never observes a
      // half-initialized session as ready.
      this.attached = true;
      browserDebugLog("cdp", "attached + domains enabled");
    })();
    this.inflightAttach = run;
    try {
      await run;
    } finally {
      if (this.inflightAttach === run) this.inflightAttach = null;
    }
  }

  /** Re-attach if the connection was lost (e.g. DevTools stole the protocol). */
  async ensureAttached(): Promise<void> {
    if (!this.isAttached) {
      await this.attach();
    }
  }

  private bindListeners(): void {
    if (this.listenersBound) {
      return;
    }
    this.listenersBound = true;
    this.debug.on("message", (_event, method, params, sessionId) => {
      this.dispatch(method, (params ?? {}) as CdpParams, sessionId || undefined);
    });
    this.debug.on("detach", () => {
      this.attached = false;
      this.childFrames.clear();
      // The connection is gone; fail every pending command now instead of
      // letting each wait out its full timeout. Handlers are kept so the next
      // ensureAttached() re-enables domains without losing subscriptions.
      this.rejectInflight(new Error("CDP debugger detached."));
    });
  }

  private async enableRoot(): Promise<void> {
    for (const domain of ROOT_DOMAINS) {
      // Required domains are fail-closed: a session whose Page/DOM/Runtime/
      // Network enablement failed is not ready for any browser tooling, so
      // attach must reject instead of reporting readiness. Tolerance for
      // unsupported domains applies only to the optional bookkeeping below.
      await this.sendEnableStrict(`${domain}.enable`);
    }
    // Accessibility powers the snapshot; enabling once is cheap (the tree is
    // computed lazily on getFullAXTree).
    await this.trySend("Accessibility.enable");
    await this.trySend("Target.setAutoAttach", IFRAME_AUTO_ATTACH);
  }

  private dispatch(method: string, params: CdpParams, sessionId: string | undefined): void {
    const projection = projectCdpEvent(method, params, sessionId);
    if (projection) {
      this.redactedEvents.push({ ...projection, at: new Date().toISOString() });
      if (this.redactedEvents.length > MAX_REDACTED_EVENTS) {
        this.redactedEvents.splice(0, this.redactedEvents.length - MAX_REDACTED_EVENTS);
      }
    }

    if (method === "Target.attachedToTarget") {
      this.onChildAttached(params);
    } else if (method === "Target.detachedFromTarget") {
      const childSessionId = typeof params.sessionId === "string" ? params.sessionId : undefined;
      if (childSessionId) {
        this.childFrames.delete(childSessionId);
      }
    }

    const handlers = this.handlers.get(method);
    if (handlers) {
      for (const handler of handlers) {
        handler(params, sessionId);
      }
    }
  }

  private onChildAttached(params: CdpParams): void {
    const childSessionId = typeof params.sessionId === "string" ? params.sessionId : undefined;
    if (!childSessionId) {
      return;
    }
    const targetInfo = params.targetInfo as { targetId?: string; url?: string } | undefined;
    this.childFrames.set(childSessionId, targetInfo?.targetId ?? "");
    browserDebugLog("cdp", "iframe child session attached", {
      sessionId: childSessionId.slice(0, 12),
      url: targetInfo?.url,
    });
    void this.enableChild(childSessionId);
  }

  private async enableChild(sessionId: string): Promise<void> {
    await this.trySend("Page.enable", {}, sessionId);
    await this.trySend("DOM.enable", {}, sessionId);
    await this.trySend("Accessibility.enable", {}, sessionId);
    // Auto-attach is not recursive, so each child must opt its own grandchildren
    // in for deeply nested cross-origin frames.
    await this.trySend("Target.setAutoAttach", IFRAME_AUTO_ATTACH, sessionId);
  }

  /**
   * Privileged internal transport for browser-owned automation. This channel is
   * never exposed to agent raw CDP: browser internals may need Target/domain
   * bookkeeping that is deliberately outside the agent exact-method catalog.
   */
  async sendInternal<T>(
    method: string,
    params: CdpParams = {},
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    return await this.sendTransport<T>(method, params, sessionId, signal);
  }

  /**
   * Agent raw-CDP admission boundary, immediately before debugger.sendCommand.
   * Target identity and protocol version are resolved from the real transport,
   * never from caller-controlled input or catalog constants.
   */
  async sendAgent<T>(
    method: string,
    params: CdpParams = {},
    sessionId: string | undefined,
    caller: CdpAgentCallContext,
    signal?: AbortSignal,
  ): Promise<T> {
    const telemetryBase = {
      method,
      ...(caller.tabId ? { tabId: caller.tabId } : {}),
      ...(caller.toolName ? { toolName: caller.toolName } : {}),
      ...(caller.agentSessionId ? { agentSessionId: caller.agentSessionId } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
    const deny = (reason: string, message: string): never => {
      this.recordAdmissionTelemetry({
        decision: "deny",
        reason,
        ...telemetryBase,
      });
      throw new CdpAdmissionError(reason, message);
    };

    if (!caller.tabId) {
      deny("missing-target-context", "CDP agent command rejected: missing tab target context.");
    }
    if (typeof method !== "string" || !method) {
      deny("malformed-method", "CDP agent command rejected: method is malformed.");
    }
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      deny("malformed-params", "CDP agent command rejected: params must be an object.");
    }
    const transportTarget = this.debug.modusTargetContext?.();
    const targetId = transportTarget?.targetId ?? "";
    const rootSessionId = transportTarget?.rootSessionId ?? "";
    if (!targetId || !rootSessionId) {
      deny(
        "missing-target-context",
        "CDP agent command rejected: transport target is unavailable.",
      );
    }
    telemetryBase.tabId = caller.tabId;
    Object.assign(telemetryBase, { targetId, rootSessionId });

    if (sessionId && sessionId !== rootSessionId && !this.childFrames.has(sessionId)) {
      deny(
        "foreign-or-unknown-session",
        "CDP agent command rejected: sessionId is not a child session of the target tab.",
      );
    }

    let protocolVersion = "";
    try {
      protocolVersion = (await this.debug.modusBrowserVersion?.()) ?? "";
    } catch {
      protocolVersion = "";
    }
    if (!protocolVersion) {
      deny(
        "protocol-version-unavailable",
        "CDP agent command rejected: real browser protocol version is unavailable.",
      );
    }
    Object.assign(telemetryBase, { protocolVersion });
    const targetFrameId = sessionId ? this.childFrames.get(sessionId) : undefined;
    let decision: CdpRustDecision;
    try {
      decision = await this.decideAdmission(
        {
          method,
          params,
          target: {
            tabId: caller.tabId,
            targetId,
            ...(sessionId ? { sessionId } : {}),
            ...(targetFrameId ? { frameId: targetFrameId } : {}),
            rootSessionId,
          },
          caller: {
            surface: "agent",
            ...(caller.toolName ? { toolName: caller.toolName } : {}),
            ...(caller.agentSessionId ? { agentSessionId: caller.agentSessionId } : {}),
          },
          protocol: { chromiumVersion: protocolVersion },
        },
        signal,
      );
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      const message = `CDP agent command rejected: rust-decision-unavailable (${
        error instanceof Error ? error.message : String(error)
      })`;
      this.recordAdmissionTelemetry({
        decision: "deny",
        reason: "rust-decision-unavailable",
        ...telemetryBase,
      });
      throw new CdpAdmissionError("rust-decision-unavailable", message);
    }
    if (!decision.allowed) {
      deny(
        decision.reason || "admission-denied",
        `CDP agent command rejected by Rust admission decision: ${decision.reason}.`,
      );
    }

    this.recordAdmissionTelemetry({
      decision: "allow",
      reason: decision.reason,
      ...telemetryBase,
    });
    return await this.sendTransport<T>(method, params, sessionId, signal);
  }

  private async sendTransport<T>(
    method: string,
    params: CdpParams = {},
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    return await this.withTimeout<T>(
      method,
      () => this.debug.sendCommand(method, params, sessionId),
      {
        timeoutMs: CDP_COMMAND_TIMEOUT_MS,
        wedgeOnTimeout: true,
        ...(signal ? { signal } : {}),
      },
    );
  }

  /** Bounded enable send whose failure propagates: used for required root
   * domains so attach can never report readiness over a half-enabled session. */
  private async sendEnableStrict(method: string, params: CdpParams = {}): Promise<void> {
    await this.withTimeout(method, () => this.debug.sendCommand(method, params), {
      timeoutMs: CDP_ENABLE_TIMEOUT_MS,
      wedgeOnTimeout: false,
    });
  }

  /** Best-effort send that swallows failures (used for enable/auto-attach). */
  private async trySend(method: string, params: CdpParams = {}, sessionId?: string): Promise<void> {
    try {
      // Bounded too: e.g. `Network.enable` hangs forever on discarded tabs.
      await this.withTimeout(method, () => this.debug.sendCommand(method, params, sessionId), {
        timeoutMs: CDP_ENABLE_TIMEOUT_MS,
        wedgeOnTimeout: false,
      });
    } catch {
      // Domain may be unsupported on this target, or the session may have
      // detached mid-navigation; non-fatal for bookkeeping commands.
    }
  }

  /**
   * Race a CDP command against a timeout and an optional abort signal. The
   * command's reject callback is registered in {@link inflight} so a detach can
   * settle it immediately. On timeout of a real command we drop the (likely
   * wedged) connection so the next ensureAttached() rebuilds a clean session.
   */
  private withTimeout<T>(
    method: string,
    start: () => Promise<unknown>,
    options: { timeoutMs: number; wedgeOnTimeout: boolean; signal?: AbortSignal },
  ): Promise<T> {
    const { timeoutMs, wedgeOnTimeout, signal } = options;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (run: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.inflight.delete(rejectInflight);
        signal?.removeEventListener("abort", onAbort);
        run();
      };
      const rejectInflight = (error: Error): void => finish(() => reject(error));
      const onAbort = (): void => rejectInflight(abortError());
      const timer = setTimeout(() => {
        if (wedgeOnTimeout) {
          this.markWedged();
        }
        rejectInflight(new Error(`CDP command "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.inflight.add(rejectInflight);
      if (signal) {
        if (signal.aborted) {
          rejectInflight(abortError());
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      start().then(
        (value) => finish(() => resolve(value as T)),
        (error) => finish(() => reject(error instanceof Error ? error : new Error(String(error)))),
      );
    });
  }

  /** Fail every pending command (detach, dispose, or a wedged timeout). */
  private rejectInflight(error: Error): void {
    if (this.inflight.size === 0) {
      return;
    }
    const pending = [...this.inflight];
    this.inflight.clear();
    for (const reject of pending) {
      reject(error);
    }
  }

  /**
   * A timed-out command means the CDP connection is probably wedged. Drop it
   * (best-effort) so the next ensureAttached() reconnects fresh; the detach
   * event fails any sibling in-flight commands. Subscriptions survive — only the
   * electron debugger is detached, not our handler map.
   */
  private markWedged(): void {
    this.attached = false;
    try {
      if (this.debug.isAttached()) {
        this.debug.detach();
      }
    } catch {
      // Already detached or teardown race — nothing to recover.
    }
  }

  /** Subscribe to a CDP event by method name; returns an unsubscribe fn. */
  on(method: string, handler: CdpEventHandler): () => void {
    let handlers = this.handlers.get(method);
    if (!handlers) {
      handlers = new Set();
      this.handlers.set(method, handlers);
    }
    handlers.add(handler);
    return () => {
      this.handlers.get(method)?.delete(handler);
    };
  }

  /** Active child iframe session ids (for per-frame snapshots). */
  childSessionIds(): string[] {
    return [...this.childFrames.keys()];
  }

  drainEvents(): RedactedCdpEvent[] {
    return this.redactedEvents.splice(0, this.redactedEvents.length);
  }

  drainAdmissionTelemetry(): CdpAdmissionTelemetry[] {
    return this.admissionTelemetry.splice(0, this.admissionTelemetry.length);
  }

  private recordAdmissionTelemetry(event: Omit<CdpAdmissionTelemetry, "at">): void {
    const entry = { ...event, at: new Date().toISOString() };
    this.admissionTelemetry.push(entry);
    if (this.admissionTelemetry.length > MAX_ADMISSION_TELEMETRY) {
      this.admissionTelemetry.splice(0, this.admissionTelemetry.length - MAX_ADMISSION_TELEMETRY);
    }
    browserDebugLog("cdp", "agent admission", entry);
  }

  /** CDP frameId for a child session, used to locate the owning iframe element. */
  frameIdForSession(sessionId: string): string | undefined {
    const frameId = this.childFrames.get(sessionId);
    return frameId ? frameId : undefined;
  }

  detach(): void {
    try {
      if (this.debug.isAttached()) {
        this.debug.detach();
      }
    } catch {
      // ignore teardown races
    }
    this.attached = false;
    this.rejectInflight(new Error("CDP session disposed."));
    this.handlers.clear();
    this.childFrames.clear();
  }
}
