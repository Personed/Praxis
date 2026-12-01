import type { TerminalInfo } from "../../shared/contracts";

/** Default foreground yield before a still-running command returns its terminal id. */
export const DEFAULT_COMMAND_YIELD_MS = 10_000;
export const MAX_COMMAND_YIELD_MS = 30_000;
const MIN_COMMAND_YIELD_MS = 250;
/** Default liveness/readiness window for a background launch. */
export const DEFAULT_BACKGROUND_YIELD_MS = 2_500;
export const MIN_BACKGROUND_YIELD_MS = 500;
export const MAX_BACKGROUND_YIELD_MS = 30_000;
export const DEFAULT_READ_YIELD_MS = 5_000;
export const MAX_READ_YIELD_MS = 30_000;
/** Poll cadence while waiting for a background process to exit or become ready. */
export const BACKGROUND_POLL_MS = 150;

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  return Math.min(Math.max(value ?? fallback, min), max);
}

export function commandYieldMs(requested: number | undefined): number {
  return clamp(requested, DEFAULT_COMMAND_YIELD_MS, MIN_COMMAND_YIELD_MS, MAX_COMMAND_YIELD_MS);
}

export function backgroundYieldMs(requested: number | undefined): number {
  return clamp(
    requested,
    DEFAULT_BACKGROUND_YIELD_MS,
    MIN_BACKGROUND_YIELD_MS,
    MAX_BACKGROUND_YIELD_MS,
  );
}

export function readYieldMs(requested: number | undefined): number {
  return clamp(requested, DEFAULT_READ_YIELD_MS, 0, MAX_READ_YIELD_MS);
}

/** A readiness contract for a background launch: "ready" when one of these holds. */
export type ReadyWhen = {
  /** A TCP port that should start accepting connections (e.g. a dev server). */
  port?: number;
  /** A regex tested against the terminal's output (e.g. "ready in \\d+ ms"). */
  log?: string;
  /** A URL that should return a 2xx response. */
  httpUrl?: string;
};

export type ReadyProbe =
  | { kind: "log"; pattern: string }
  | { kind: "port"; port: number }
  | { kind: "http"; url: string };

/** Probes in `evaluateReady` order; empty log/httpUrl are skipped (JS falsy). */
export function readyProbes(readyWhen: ReadyWhen): ReadyProbe[] {
  const probes: ReadyProbe[] = [];
  if (readyWhen.log) {
    probes.push({ kind: "log", pattern: readyWhen.log });
  }
  if (readyWhen.port !== undefined) {
    probes.push({ kind: "port", port: readyWhen.port });
  }
  if (readyWhen.httpUrl) {
    probes.push({ kind: "http", url: readyWhen.httpUrl });
  }
  return probes;
}

export function readyProbeSignal(probe: ReadyProbe): string {
  if (probe.kind === "log") {
    return `log matched /${probe.pattern}/`;
  }
  if (probe.kind === "port") {
    return `port ${probe.port} is accepting connections`;
  }
  return `${probe.url} returned a successful response`;
}

/** Normalize a command for reuse matching (collapse whitespace). */
export function normalizeCommandKey(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

type ReusableTerminalRecord = {
  exited: boolean;
  info: Pick<TerminalInfo, "origin" | "sessionId" | "cwd" | "command">;
};

/**
 * Find a still-running agent terminal in the same session already running the
 * identical command in the same cwd. Pure over insertion-ordered records.
 */
export function findReusableBackgroundTerminalRecord<T extends ReusableTerminalRecord>(
  records: Iterable<T>,
  input: { sessionId?: string; cwd: string; command: string },
): T | undefined {
  const key = normalizeCommandKey(input.command);
  for (const record of records) {
    if (
      !record.exited &&
      record.info.origin === "agent" &&
      record.info.sessionId === input.sessionId &&
      record.info.cwd === input.cwd &&
      record.info.command !== undefined &&
      normalizeCommandKey(record.info.command) === key
    ) {
      return record;
    }
  }
  return undefined;
}
