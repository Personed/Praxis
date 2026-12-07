import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { app, BrowserWindow, type BrowserWindow as BrowserWindowType } from "electron";
import type { TerminalEvent, TerminalInfo } from "../../shared/contracts";
import { TerminalInputCodec } from "../../shared/terminal-input-codec";
import { getDatabase } from "../db/database";
import { IPC_CHANNELS } from "../ipc/channels";
import { getSelectedWorkspace } from "../ipc/workspace-selection";
import { publishManagedProcessChange } from "../process/managed-process-bus";
import { agentCommandEnv, agentCommandExecution, defaultShellFor } from "./agent-command-policy";
import {
  acceptsTerminalInput,
  removeTerminalRecord,
  resizeTerminalRecord,
  shouldKillTerminal,
  terminalInfos,
} from "./terminal-actions";
import {
  BACKGROUND_POLL_MS,
  backgroundYieldMs,
  commandYieldMs,
  findReusableBackgroundTerminalRecord,
  type ReadyWhen,
  readYieldMs,
  readyProbeSignal,
  readyProbes,
} from "./terminal-agent-run";
import {
  terminalEventWorkspaceId,
  workspaceMayReceiveTerminalEvent,
} from "./terminal-event-isolation";
import { TerminalGrid } from "./terminal-grid";
import { applyTerminalHostEvent, type HostEvent } from "./terminal-host-events";
import { pushHostEventLines } from "./terminal-host-lines";
import { deriveTitle, interactiveShellArgs, matchesReadyLog } from "./terminal-output";
import { type TerminalRead, terminalReadFor, terminalReadNeedsWait } from "./terminal-read";
import { findRunningUserTerminalRecord, insertTerminalRecord } from "./terminal-registry-state";
import {
  recordTerminalPersistenceFlushError,
  recordTerminalPersistenceFlushSuccess,
  recordTerminalPersistenceScheduled,
  recordTerminalRoute,
  type TerminalPersistenceFlushReason,
} from "./terminal-rollout-diagnostics";
import { type RunCommandResult, runCommandResultFor } from "./terminal-run-result";
import { spawnHostCommand, type TerminalSpawnInput, terminalInfoForSpawn } from "./terminal-spawn";
import { summarizeTerminalRecords } from "./terminal-summary";

type TerminalRecord = {
  info: TerminalInfo;
  /**
   * Headless VT screen that renders raw PTY output the way the agent would see
   * it (cursor moves / carriage returns / clears applied), so in-place progress
   * redraws collapse instead of duplicating. Backs all agent reads + persist.
   */
  grid: TerminalGrid;
  /** Bounded raw PTY stream for stable, byte-cursor agent reads. */
  output: { text: string; produced: number };
  waiters: Set<(change: "data" | "exit") => void>;
  exited: boolean;
};

const terminals = new Map<string, TerminalRecord>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
let host: ChildProcessWithoutNullStreams | undefined;
let hostBuffer = "";
/** Last window that touched the terminal system; agent-run terminals emit here. */
let lastWindow: BrowserWindowType | undefined;

/**
 * Environment for agent-run commands: deterministic and non-interactive.
 * Disables animated progress redraws, pagers, and color. Runtime UTF-8 knobs
 * (Python) remain here; console CP 65001 is applied by the shared shell prelude.
 */
const AGENT_COMMAND_ENV: Record<string, string> = agentCommandEnv();

export {
  DEFAULT_BACKGROUND_YIELD_MS,
  DEFAULT_COMMAND_YIELD_MS,
  DEFAULT_READ_YIELD_MS,
  MAX_BACKGROUND_YIELD_MS,
  MAX_COMMAND_YIELD_MS,
  MIN_BACKGROUND_YIELD_MS,
  type ReadyWhen,
} from "./terminal-agent-run";

// Cap how often a terminal's scrollback snapshot hits SQLite. Without this, a
// burst of output (think `npm install`) fires one synchronous upsert per chunk
// on the main process and visibly stalls every terminal.
const PERSIST_THROTTLE_MS = 600;

/** First match for `exe` across the PATH dirs, or undefined. */
function resolveOnPath(exe: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = join(dir, exe);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Pick the default shell. On Windows we mirror what Cursor/VS Code do: prefer
 * PowerShell 7 (`pwsh`), then Windows PowerShell (always present in System32),
 * and only fall back to the bare `cmd` from COMSPEC. `MODUS_DEFAULT_SHELL`
 * overrides everything.
 */
function defaultShell(): string {
  return defaultShellFor(
    process.platform,
    process.env.MODUS_DEFAULT_SHELL,
    process.env.SHELL,
    resolveOnPath,
  );
}

function sidecarExecutableName(): string {
  return process.platform === "win32" ? "modus-pty-host.exe" : "modus-pty-host";
}

function resolveSidecarPath(): string {
  const executable = sidecarExecutableName();
  const candidates = [
    process.env.MODUS_PTY_HOST_PATH,
    app.isPackaged ? join(process.resourcesPath, "bin", executable) : undefined,
    join(process.cwd(), "target", "release", executable),
    join(process.cwd(), "..", "..", "target", "release", executable),
    join(process.cwd(), "target", "debug", executable),
    join(process.cwd(), "..", "..", "target", "debug", executable),
  ].filter((candidate): candidate is string => Boolean(candidate));

  const match = candidates.find((candidate) => existsSync(candidate));

  if (!match) {
    throw new Error(
      `Unable to find ${executable}. Run npm --workspace @modus/desktop run build:pty.`,
    );
  }

  return match;
}

/**
 * SEC-05/S4 delivery boundary: terminal events carry workspace-sensitive
 * output, so they are only delivered to windows whose main-owned workspace
 * selection matches the terminal's workspace. A window that never selected a
 * workspace — or switched away — receives nothing, and events whose owning
 * terminal can no longer be resolved fail closed. This replaces the former
 * single-window broadcast, which leaked output across workspaces in the same
 * renderer process.
 */
export function emitTerminalEvent(event: TerminalEvent, explicit?: BrowserWindowType): void {
  const eventWorkspace = terminalEventWorkspaceId(
    event,
    (terminalId) => terminals.get(terminalId)?.info.workspaceId,
  );
  if (!eventWorkspace) {
    return;
  }
  const candidates = new Set<BrowserWindowType>();
  if (explicit && !explicit.isDestroyed()) {
    candidates.add(explicit);
  }
  if (lastWindow && !lastWindow.isDestroyed()) {
    candidates.add(lastWindow);
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      candidates.add(window);
    }
  }
  for (const window of candidates) {
    const windowWorkspace = getSelectedWorkspace(window.webContents);
    if (workspaceMayReceiveTerminalEvent(eventWorkspace, windowWorkspace)) {
      window.webContents.send(IPC_CHANNELS.terminalEvent, event);
    }
  }
}

function persistTerminalOutput(terminal: TerminalRecord): void {
  getDatabase()
    .prepare(
      `insert into terminal_outputs (terminal_id, workspace_id, cwd, output, updated_at)
       values (?, ?, ?, ?, ?)
       on conflict(terminal_id) do update set
         output = excluded.output,
         updated_at = excluded.updated_at`,
    )
    .run(
      terminal.info.id,
      terminal.info.workspaceId,
      terminal.info.cwd,
      terminal.grid.render(),
      new Date().toISOString(),
    );
}

function persistOutput(terminalId: string, reason: TerminalPersistenceFlushReason): void {
  const terminal = terminals.get(terminalId);
  if (!terminal) return;
  try {
    persistTerminalOutput(terminal);
    recordTerminalPersistenceFlushSuccess(reason);
  } catch (error) {
    recordTerminalPersistenceFlushError(reason, error);
    throw error;
  }
}

/** Throttle SQLite writes: at most one upsert per terminal per window. */
function schedulePersist(terminalId: string): void {
  if (persistTimers.has(terminalId)) {
    recordTerminalPersistenceScheduled(true);
    return;
  }
  recordTerminalPersistenceScheduled(false);
  const timer = setTimeout(() => {
    persistTimers.delete(terminalId);
    persistOutput(terminalId, "throttle");
  }, PERSIST_THROTTLE_MS);
  // Don't let a pending snapshot keep the process alive on shutdown.
  timer.unref?.();
  persistTimers.set(terminalId, timer);
}

/** Persist immediately and cancel any pending throttle during shutdown. */
function flushPersist(terminalId: string): void {
  const timer = persistTimers.get(terminalId);
  if (timer) {
    clearTimeout(timer);
    persistTimers.delete(terminalId);
  }
  persistOutput(terminalId, "shutdown");
}

function flushTerminalPersist(
  terminal: TerminalRecord,
  reason: TerminalPersistenceFlushReason,
): void {
  const timer = persistTimers.get(terminal.info.id);
  if (timer) {
    clearTimeout(timer);
    persistTimers.delete(terminal.info.id);
  }
  try {
    persistTerminalOutput(terminal);
    recordTerminalPersistenceFlushSuccess(reason);
  } catch (error) {
    recordTerminalPersistenceFlushError(reason, error);
    throw error;
  }
}

function writeHost(command: unknown): void {
  if (!host) {
    throw new Error("PTY host is not running.");
  }

  host.stdin.write(`${JSON.stringify(command)}\n`);
}

function applyHostEventEffects(event: HostEvent): void {
  const effects = applyTerminalHostEvent(terminals, event, new Date().toISOString());

  // Output effects precede the renderer event, matching the original append path.
  if (event.type === "data" || (event.type === "error" && event.id)) {
    const data = event.type === "data" ? event.data : `\r\n[pty-host error] ${event.message}\r\n`;
    for (const terminalId of effects.dataChanged) {
      const terminal = terminals.get(terminalId);
      if (!terminal) {
        continue;
      }
      terminal.grid.write(data);
      for (const waiter of terminal.waiters) waiter("data");
      schedulePersist(terminalId);
    }
  }

  for (const terminalEvent of effects.events) {
    emitTerminalEvent(terminalEvent);
  }

  for (const terminal of effects.exitedRecords) {
    flushTerminalPersist(terminal, "exit");
    for (const waiter of terminal.waiters) waiter("exit");
  }

  for (const terminal of effects.prunedRecords) {
    terminal.grid.dispose();
  }

  if (effects.managedProcessChanged) {
    publishManagedProcessChange();
  }
}

function handleHostEvent(event: HostEvent): void {
  applyHostEventEffects(event);
}

function ensureHost(window?: BrowserWindowType): ChildProcessWithoutNullStreams {
  if (window && !window.isDestroyed()) {
    lastWindow = window;
  }

  if (host && !host.killed) {
    return host;
  }

  host = spawn(resolveSidecarPath(), [], {
    windowsHide: true,
  });
  hostBuffer = "";

  host.stdout.on("data", (chunk) => {
    const split = pushHostEventLines(hostBuffer, chunk.toString("utf8"));
    hostBuffer = split.buffer;
    for (const line of split.lines) {
      handleHostEvent(JSON.parse(line) as HostEvent);
    }
  });

  host.stderr.on("data", (chunk) => {
    console.error("[modus-pty-host]", chunk.toString("utf8"));
  });

  host.on("exit", () => {
    host = undefined;
    for (const terminal of terminals.values()) {
      if (!terminal.exited) {
        applyHostEventEffects({ type: "exit", id: terminal.info.id, exit_code: 1 });
      }
    }
  });

  return host;
}

type SpawnTerminalInput = TerminalSpawnInput & {
  window?: BrowserWindowType;
};

/** Shared spawn path for both interactive shells and agent-run commands. */
function spawnTerminal(input: SpawnTerminalInput): TerminalRecord {
  ensureHost(input.window);

  const id = randomUUID();
  const info: TerminalInfo = terminalInfoForSpawn(id, input, new Date().toISOString());

  const record: TerminalRecord = {
    info,
    grid: new TerminalGrid(input.cols, input.rows),
    output: { text: "", produced: 0 },
    waiters: new Set(),
    exited: false,
  };
  const registration = insertTerminalRecord(terminals, record);

  writeHost(spawnHostCommand(id, input, process.cwd(), AGENT_COMMAND_ENV));

  for (const event of registration.events) {
    emitTerminalEvent(event, input.window);
  }
  if (registration.managedProcessChanged) {
    publishManagedProcessChange();
  }
  return record;
}

export function createTerminal(
  window: BrowserWindowType,
  input: { workspaceId: string; cwd?: string; cols?: number; rows?: number; sessionId?: string },
): TerminalInfo {
  recordTerminalRoute("legacy-ts", "create");
  const cwd = input.cwd ?? homedir();
  if (input.cwd === undefined) {
    const existing = findRunningUserTerminalRecord(terminals.values(), input.workspaceId, cwd);
    if (existing) {
      return { ...existing.info };
    }
  }
  const shell = defaultShell();
  const interactiveArgs = interactiveShellArgs(shell);
  const record = spawnTerminal({
    workspaceId: input.workspaceId,
    cwd,
    shell,
    cols: input.cols ?? 80,
    rows: input.rows ?? 24,
    origin: "user",
    window,
    ...(interactiveArgs !== undefined ? { args: interactiveArgs } : {}),
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
  });
  return { ...record.info };
}

function abortError(): Error {
  const error = new Error("Tool call aborted by user.");
  error.name = "AbortError";
  return error;
}

function waitForExit(
  record: TerminalRecord,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<"exited" | "timeout"> {
  if (signal?.aborted) {
    killTerminalImpl(record.info.id);
    return Promise.reject(abortError());
  }
  if (record.exited) return Promise.resolve("exited");
  return new Promise((resolve, reject) => {
    const finish = (outcome?: "exited" | "timeout", error?: Error): void => {
      clearTimeout(timer);
      record.waiters.delete(waiter);
      signal?.removeEventListener("abort", onAbort);
      error ? reject(error) : resolve(outcome ?? "timeout");
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    timer.unref?.();
    const waiter = (change: "data" | "exit"): void => {
      if (change === "exit") finish("exited");
    };
    const onAbort = (): void => {
      killTerminalImpl(record.info.id);
      finish(undefined, abortError());
    };
    record.waiters.add(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export type { RunCommandResult } from "./terminal-run-result";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/** Resolve true if a TCP connection to the port succeeds within `timeoutMs`. */
function checkPort(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 500,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const socket = netConnect({ port, host });
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(ok);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      reject(abortError());
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/** Resolve true if `url` answers with a 2xx status within `timeoutMs`. */
async function checkHttp(url: string, timeoutMs = 1500, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "manual" });
    if (signal?.aborted) throw abortError();
    return response.status >= 200 && response.status < 400;
  } catch {
    if (signal?.aborted) throw abortError();
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Evaluate a readiness contract once; returns the first signal that holds. */
async function evaluateReady(
  record: TerminalRecord,
  readyWhen: ReadyWhen,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted) throw abortError();
  for (const probe of readyProbes(readyWhen)) {
    if (probe.kind === "log" && matchesReadyLog(record.grid.render(), probe.pattern)) {
      return readyProbeSignal(probe);
    }
    if (probe.kind === "port" && (await checkPort(probe.port, "127.0.0.1", 500, signal))) {
      return readyProbeSignal(probe);
    }
    if (probe.kind === "http" && (await checkHttp(probe.url, 1500, signal))) {
      return readyProbeSignal(probe);
    }
  }
  return undefined;
}

type BackgroundOutcome =
  | { kind: "exited" }
  | { kind: "ready"; signal: string }
  | { kind: "alive" }
  | { kind: "alive-not-ready" };

/**
 * Watch a freshly spawned background process for up to `yieldMs`: resolve as
 * soon as it exits or (when a `readyWhen` contract is given) becomes ready;
 * otherwise resolve "alive" / "alive-not-ready" at the deadline. This is the
 * core liveness/readiness check that lets the agent tell a real start from a
 * launcher that died immediately.
 */
async function waitForReadyOrExit(
  record: TerminalRecord,
  options: {
    yieldMs: number;
    readyWhen?: ReadyWhen | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<BackgroundOutcome> {
  if (options.signal?.aborted) {
    killTerminalImpl(record.info.id);
    throw abortError();
  }
  const onAbort = (): void => killTerminalImpl(record.info.id);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const deadline = Date.now() + options.yieldMs;
  try {
    while (true) {
      if (options.signal?.aborted) throw abortError();
      if (record.exited) return { kind: "exited" };
      if (options.readyWhen) {
        const readySignal = await evaluateReady(record, options.readyWhen, options.signal);
        if (readySignal) return { kind: "ready", signal: readySignal };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(BACKGROUND_POLL_MS, remaining), options.signal);
    }
    if (options.signal?.aborted) throw abortError();
    if (record.exited) return { kind: "exited" };
    return options.readyWhen ? { kind: "alive-not-ready" } : { kind: "alive" };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

function findReusableBackgroundTerminal(input: {
  sessionId?: string;
  cwd: string;
  command: string;
}): TerminalRecord | undefined {
  return findReusableBackgroundTerminalRecord(terminals.values(), input);
}

/**
 * Run a command in a managed PTY terminal that shows up in the side panel.
 *
 * - `background: false` waits up to `yieldMs` for completion. If it finishes,
 *   the exit code + output are returned. If it outruns the timeout it is left
 *   running (promoted to a background terminal) so the agent never loses a
 *   long-lived process — matching Cursor's behaviour.
 * - `background: true` spawns the process, then watches it for a yield window
 *   (`yieldMs`) and reports whether it stayed ALIVE (optionally READY, via
 *   `readyWhen`) or already EXITED. A process that dies inside the window is
 *   reported as exited-with-code, so a launcher that fails immediately can no
 *   longer be mistaken for a successful start.
 */
export async function runAgentCommand(input: {
  workspaceId: string;
  cwd: string;
  command: string;
  background: boolean;
  sessionId?: string;
  runId?: string;
  yieldMs?: number;
  readyWhen?: ReadyWhen;
  reuse?: boolean;
  cols?: number;
  rows?: number;
  outputBytes?: number;
  signal?: AbortSignal;
  window?: BrowserWindowType;
}): Promise<RunCommandResult> {
  recordTerminalRoute("legacy-ts", "run");
  if (input.signal?.aborted) throw abortError();
  const outputBytes = input.outputBytes ?? 12 * 1024;
  const startedAt = Date.now();

  const resultFor = (
    record: TerminalRecord,
    extra: Partial<RunCommandResult> = {},
  ): RunCommandResult =>
    runCommandResultFor(
      {
        info: record.info,
        rendered: record.grid.render(),
        produced: record.output.produced,
        background: input.background,
        outputBytes,
        durationMs: Date.now() - startedAt,
      },
      extra,
    );

  // Background reuse: if an identical command is already running in this session
  // and cwd, hand back the live terminal instead of spawning a duplicate (avoids
  // port drift from "restart the server" opening a fresh terminal each time).
  if (input.background && input.reuse !== false) {
    const existing = findReusableBackgroundTerminal({
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      cwd: input.cwd,
      command: input.command,
    });
    if (existing) {
      await existing.grid.flush();
      if (input.signal?.aborted) throw abortError();
      return resultFor(existing, { alive: true, reused: true });
    }
  }

  // Port awareness: detect when the requested readiness port is already taken
  // before we even spawn — a server is probably already up (or the port is
  // occupied), so a fresh launch will likely fail to bind.
  let portInUse: number | undefined;
  if (input.background && input.readyWhen?.port !== undefined) {
    if (await checkPort(input.readyWhen.port, "127.0.0.1", 500, input.signal)) {
      portInUse = input.readyWhen.port;
    }
  }

  const execution = agentCommandExecution(input.command, input.cwd, defaultShell());
  if (input.signal?.aborted) throw abortError();
  const record = spawnTerminal({
    workspaceId: input.workspaceId,
    cwd: input.cwd,
    shell: execution.shell,
    cols: input.cols ?? 120,
    rows: input.rows ?? 30,
    origin: "agent",
    command: input.command,
    title: deriveTitle(input.command),
    args: execution.args,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.window !== undefined ? { window: input.window } : {}),
  });

  if (input.background) {
    const yieldMs = backgroundYieldMs(input.yieldMs);
    const outcome = await waitForReadyOrExit(record, {
      yieldMs,
      ...(input.readyWhen ? { readyWhen: input.readyWhen } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const extra: Partial<RunCommandResult> = portInUse !== undefined ? { portInUse } : {};
    await record.grid.flush();
    if (input.signal?.aborted) {
      killTerminalImpl(record.info.id);
      throw abortError();
    }
    switch (outcome.kind) {
      case "exited":
        return resultFor(record, extra);
      case "ready":
        return resultFor(record, {
          ...extra,
          alive: true,
          ready: true,
          readySignal: outcome.signal,
        });
      case "alive-not-ready":
        return resultFor(record, { ...extra, alive: true, ready: false });
      default:
        return resultFor(record, { ...extra, alive: true });
    }
  }

  const yieldMs = commandYieldMs(input.yieldMs);
  const outcome = await waitForExit(record, yieldMs, input.signal);
  await record.grid.flush();
  if (input.signal?.aborted) {
    killTerminalImpl(record.info.id);
    throw abortError();
  }
  return resultFor(record, { timedOut: outcome === "timeout" });
}

const terminalInputCodecs = new Map<string, TerminalInputCodec>();

export function writeTerminal(terminalId: string, data: string): void {
  recordTerminalRoute("legacy-ts", "write");
  if (acceptsTerminalInput(terminals.get(terminalId))) {
    let codec = terminalInputCodecs.get(terminalId);
    if (!codec) {
      codec = new TerminalInputCodec();
      terminalInputCodecs.set(terminalId, codec);
    }
    const encoded = codec.encode(data);
    if (encoded.length > 0) {
      writeHost({ type: "write", id: terminalId, data: encoded });
    }
  }
}

export function resizeTerminal(terminalId: string, cols: number, rows: number): void {
  recordTerminalRoute("legacy-ts", "resize");
  const terminal = terminals.get(terminalId);
  if (resizeTerminalRecord(terminal, cols, rows)) {
    terminal?.grid.resize(cols, rows);
    writeHost({ type: "resize", id: terminalId, cols, rows });
  }
}

function killTerminalImpl(terminalId: string): void {
  if (shouldKillTerminal(terminals.get(terminalId))) {
    writeHost({ type: "kill", id: terminalId });
  }
}

/** Stop the process but keep the record as `exited` (history stays readable). */
export function killTerminal(terminalId: string): void {
  recordTerminalRoute("legacy-ts", "kill");
  killTerminalImpl(terminalId);
}

/** Stop (if running) and forget the terminal entirely. */
export function removeTerminal(terminalId: string): void {
  recordTerminalRoute("legacy-ts", "remove");
  const terminal = terminals.get(terminalId);
  if (!terminal) {
    return;
  }
  if (shouldKillTerminal(terminal)) {
    writeHost({ type: "kill", id: terminalId });
  }
  for (const waiter of terminal.waiters) waiter("exit");
  flushTerminalPersist(terminal, "removal");
  terminal.grid.dispose();
  terminalInputCodecs.delete(terminalId);
  removeTerminalRecord(terminals, terminalId);
}

export function listTerminals(): TerminalInfo[] {
  recordTerminalRoute("legacy-ts", "list");
  return terminalInfos(terminals.values());
}

export type { TerminalRead } from "./terminal-read";

function waitForChange(
  terminal: TerminalRecord,
  yieldMs: number,
  signal?: AbortSignal,
  abortAction?: () => void,
): Promise<void> {
  if (yieldMs <= 0) return Promise.resolve();
  if (signal?.aborted) {
    abortAction?.();
    return Promise.reject(abortError());
  }
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown): void => {
      clearTimeout(timer);
      terminal.waiters.delete(onChange);
      signal?.removeEventListener("abort", onSignalAbort);
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(finish, yieldMs);
    timer.unref?.();
    const onChange = (): void => finish();
    const onSignalAbort = (): void => {
      abortAction?.();
      finish(abortError());
    };
    terminal.waiters.add(onChange);
    signal?.addEventListener("abort", onSignalAbort, { once: true });
    if (signal?.aborted) onSignalAbort();
  });
}

/** Read stable incremental output, optionally waiting for the next change. */
export async function readTerminal(input: {
  terminalId: string;
  sinceCursor?: number;
  maxBytes?: number;
  yieldMs?: number;
  signal?: AbortSignal;
}): Promise<TerminalRead | undefined> {
  recordTerminalRoute("legacy-ts", "read");
  const terminal = terminals.get(input.terminalId);
  if (!terminal) return undefined;

  if (input.sinceCursor !== undefined) {
    const yieldMs = readYieldMs(input.yieldMs);
    if (terminalReadNeedsWait(terminal.exited, terminal.output.produced, input.sinceCursor)) {
      await waitForChange(terminal, yieldMs, input.signal);
    }
  }

  return terminalReadFor(
    {
      info: terminal.info,
      output: terminal.output.text,
      produced: terminal.output.produced,
    },
    input,
  );
}

export function shutdownTerminals(): void {
  for (const id of terminals.keys()) flushPersist(id);
  if (host && !host.killed) writeHost({ type: "shutdown" });
}

export function getTerminalOutput(terminalId: string): string {
  recordTerminalRoute("legacy-ts", "render");
  const active = terminals.get(terminalId)?.grid.render();
  if (active !== undefined) {
    return active;
  }

  const row = getDatabase()
    .prepare("select output from terminal_outputs where terminal_id = ?")
    .get(terminalId) as { output: string } | undefined;
  return row?.output ?? "";
}

/**
 * A compact, model-facing snapshot of the terminals relevant to a session, used
 * to give the agent passive awareness of what's running (like Cursor's terminal
 * status). Returns "" when there is nothing to report.
 */
export function summarizeTerminals(filter?: { sessionId?: string; workspaceId?: string }): string {
  recordTerminalRoute("legacy-ts", "summarize");
  return summarizeTerminalRecords(
    [...terminals.values()].map((record) => ({
      info: record.info,
      render: () => record.grid.render(),
    })),
    filter,
  );
}
