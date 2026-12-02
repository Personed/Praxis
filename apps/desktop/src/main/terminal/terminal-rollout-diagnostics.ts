/**
 * Bounded rollout diagnostics for terminal ownership. Metadata only: operation
 * names, route names, counters, lifecycle generations/cursors and error kinds.
 * Never include commands, cwd, terminal output, ids, tokens or paths here.
 */

const LIFECYCLE_RING_LIMIT = 20;
const LOG_EVERY = 25;

export const TERMINAL_OPERATIONS = [
  "run",
  "read",
  "list",
  "summarize",
  "render",
  "write",
  "kill",
  "create",
  "resize",
  "remove",
  "lifecycle",
] as const;

export type TerminalOperation = (typeof TERMINAL_OPERATIONS)[number];
export type TerminalRoute = "rust-reverse" | "legacy-ts";
export type LifecyclePublishKind = "none" | "initial" | "subsequent";

type RouteCounters = Record<TerminalRoute, Record<TerminalOperation, number>>;

type LifecycleRingEntry = {
  at: string;
  type: "initialized" | "published" | "recovered" | "error";
  generation?: number;
  cursor?: number;
  publishKind?: LifecyclePublishKind;
  backoffMs?: number;
  errorKind?: string;
};

export type TerminalRolloutDiagnostics = {
  routes: RouteCounters;
  lifecycle: {
    initialized: boolean;
    generation?: number | undefined;
    cursor?: number | undefined;
    polls: number;
    initialPublications: number;
    subsequentPublications: number;
    errors: number;
    recoveries: number;
    lastErrorKind?: string | undefined;
    lastBackoffMs?: number | undefined;
  };
  recentLifecycleEvents: LifecycleRingEntry[];
};

function zeroOperationCounters(): Record<TerminalOperation, number> {
  return Object.fromEntries(TERMINAL_OPERATIONS.map((operation) => [operation, 0])) as Record<
    TerminalOperation,
    number
  >;
}

function initialDiagnostics(): TerminalRolloutDiagnostics {
  return {
    routes: {
      "rust-reverse": zeroOperationCounters(),
      "legacy-ts": zeroOperationCounters(),
    },
    lifecycle: {
      initialized: false,
      polls: 0,
      initialPublications: 0,
      subsequentPublications: 0,
      errors: 0,
      recoveries: 0,
    },
    recentLifecycleEvents: [],
  };
}

let diagnostics = initialDiagnostics();

function pushLifecycleEvent(entry: Omit<LifecycleRingEntry, "at">): void {
  diagnostics.recentLifecycleEvents.push({ at: new Date().toISOString(), ...entry });
  if (diagnostics.recentLifecycleEvents.length > LIFECYCLE_RING_LIMIT) {
    diagnostics.recentLifecycleEvents.splice(
      0,
      diagnostics.recentLifecycleEvents.length - LIFECYCLE_RING_LIMIT,
    );
  }
}

/** Count one terminal operation implementation route. */
export function recordTerminalRoute(route: TerminalRoute, operation: TerminalOperation): void {
  const count = ++diagnostics.routes[route][operation];
  if (count === 1 || count % LOG_EVERY === 0) {
    console.info(`[terminal-rollout] route=${route} operation=${operation} count=${count}`);
  }
}

/** Record one successful lifecycle poll and whether it caused publication. */
export function recordTerminalLifecycleResult(input: {
  generation: number;
  changed: boolean;
  publishKind: LifecyclePublishKind;
  recovered: boolean;
  initialSync: boolean;
}): void {
  const lifecycle = diagnostics.lifecycle;
  lifecycle.initialized = true;
  lifecycle.generation = input.generation;
  lifecycle.cursor = input.generation;
  lifecycle.polls += 1;
  if (input.publishKind === "initial") lifecycle.initialPublications += 1;
  if (input.publishKind === "subsequent") lifecycle.subsequentPublications += 1;

  if (input.initialSync) {
    pushLifecycleEvent({
      type: "initialized",
      generation: input.generation,
      cursor: input.generation,
      publishKind: input.publishKind,
    });
    console.info(
      `[terminal-rollout] lifecycle initialized generation=${input.generation} cursor=${input.generation} publishKind=${input.publishKind}`,
    );
  } else if (input.publishKind !== "none") {
    pushLifecycleEvent({
      type: "published",
      generation: input.generation,
      cursor: input.generation,
      publishKind: input.publishKind,
    });
    console.info(
      `[terminal-rollout] lifecycle published kind=${input.publishKind} generation=${input.generation} cursor=${input.generation}`,
    );
  }

  if (input.recovered) {
    lifecycle.recoveries += 1;
    pushLifecycleEvent({
      type: "recovered",
      generation: input.generation,
      cursor: input.generation,
    });
    console.info(
      `[terminal-rollout] lifecycle recovered generation=${input.generation} cursor=${input.generation}`,
    );
  }
}

/** Record one lifecycle polling failure and the bounded backoff chosen. */
export function recordTerminalLifecycleError(error: unknown, backoffMs: number): void {
  const errorKind = error instanceof Error ? error.name : "Error";
  diagnostics.lifecycle.errors += 1;
  diagnostics.lifecycle.lastErrorKind = errorKind;
  diagnostics.lifecycle.lastBackoffMs = backoffMs;
  pushLifecycleEvent({ type: "error", errorKind, backoffMs });
  console.warn(`[terminal-rollout] lifecycle error kind=${errorKind} backoffMs=${backoffMs}`);
}

/** Structured snapshot for focused tests and future diagnostics endpoints. */
export function terminalRolloutDiagnostics(): TerminalRolloutDiagnostics {
  return structuredClone(diagnostics);
}

export function resetTerminalRolloutDiagnosticsForTest(): void {
  diagnostics = initialDiagnostics();
}
