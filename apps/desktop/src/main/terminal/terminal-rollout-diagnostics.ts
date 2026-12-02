/**
 * Bounded rollout diagnostics for terminal ownership. Metadata only: operation
 * names, route names, counters, lifecycle generations/cursors, persistence
 * causes, connection state transitions and error kinds. Never include commands,
 * cwd, terminal output, ids, tokens or paths here.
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
export type TerminalPersistenceFlushReason = "throttle" | "exit" | "removal" | "shutdown";

type RouteCounters = Record<TerminalRoute, Record<TerminalOperation, number>>;
type ReverseOperationCounters = Record<
  TerminalOperation,
  {
    successes: number;
    failures: number;
    aborts: number;
    recoveries: number;
    awaitingRecovery: boolean;
    lastErrorKind?: string;
  }
>;
type PersistenceCounters = Record<
  TerminalPersistenceFlushReason,
  { attempts: number; successes: number; errors: number }
>;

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
  reverse: {
    connections: number;
    disconnects: number;
    reconnects: number;
    connectErrors: number;
    lastConnectErrorKind?: string | undefined;
    operations: ReverseOperationCounters;
  };
  persistence: {
    scheduled: number;
    coalesced: number;
    flushes: PersistenceCounters;
    lastErrorKind?: string | undefined;
  };
};

function zeroOperationCounters(): Record<TerminalOperation, number> {
  return Object.fromEntries(TERMINAL_OPERATIONS.map((operation) => [operation, 0])) as Record<
    TerminalOperation,
    number
  >;
}

function zeroReverseOperationCounters(): ReverseOperationCounters {
  return Object.fromEntries(
    TERMINAL_OPERATIONS.map((operation) => [
      operation,
      { successes: 0, failures: 0, aborts: 0, recoveries: 0, awaitingRecovery: false },
    ]),
  ) as ReverseOperationCounters;
}

function zeroPersistenceFlushCounters(): PersistenceCounters {
  return {
    throttle: { attempts: 0, successes: 0, errors: 0 },
    exit: { attempts: 0, successes: 0, errors: 0 },
    removal: { attempts: 0, successes: 0, errors: 0 },
    shutdown: { attempts: 0, successes: 0, errors: 0 },
  };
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
    reverse: {
      connections: 0,
      disconnects: 0,
      reconnects: 0,
      connectErrors: 0,
      operations: zeroReverseOperationCounters(),
    },
    persistence: {
      scheduled: 0,
      coalesced: 0,
      flushes: zeroPersistenceFlushCounters(),
    },
  };
}

let diagnostics = initialDiagnostics();

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

function milestone(count: number): boolean {
  return count === 1 || count % LOG_EVERY === 0;
}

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
  if (milestone(count)) {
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

/** Record a reverse socket connection, including reconnects after a close. */
export function recordTerminalReverseConnect(reconnected = false): void {
  const reverse = diagnostics.reverse;
  if (reconnected) {
    reverse.reconnects += 1;
    console.info(`[terminal-rollout] reverse reconnect count=${reverse.reconnects}`);
  } else {
    reverse.connections += 1;
    console.info(`[terminal-rollout] reverse connected count=${reverse.connections}`);
  }
}

/** Record a reverse socket close without endpoint or credential metadata. */
export function recordTerminalReverseDisconnect(): void {
  diagnostics.reverse.disconnects += 1;
  console.info(`[terminal-rollout] reverse disconnected count=${diagnostics.reverse.disconnects}`);
}

/** Record one reverse connect failure by bounded error kind only. */
export function recordTerminalReverseConnectError(error: unknown): void {
  const kind = errorKind(error);
  diagnostics.reverse.connectErrors += 1;
  diagnostics.reverse.lastConnectErrorKind = kind;
  console.warn(`[terminal-rollout] reverse connect error kind=${kind}`);
}

/** Record the bounded outcome of one reverse terminal operation. */
export function recordTerminalReverseOperationResult(
  operation: TerminalOperation,
  outcome: "success" | "failure" | "abort",
  error?: unknown,
): void {
  const counters = diagnostics.reverse.operations[operation];
  if (outcome === "abort") {
    counters.aborts += 1;
    return;
  }
  if (outcome === "failure") {
    counters.failures += 1;
    counters.awaitingRecovery = true;
    counters.lastErrorKind = errorKind(error);
    console.warn(
      `[terminal-rollout] reverse operation failure operation=${operation} kind=${counters.lastErrorKind}`,
    );
    return;
  }
  if (counters.awaitingRecovery) {
    counters.awaitingRecovery = false;
    counters.recoveries += 1;
    console.info(`[terminal-rollout] reverse operation recovered operation=${operation}`);
  }
  counters.successes += 1;
}

/** Count throttled persistence scheduling and timer coalescing. */
export function recordTerminalPersistenceScheduled(coalesced: boolean): void {
  if (coalesced) {
    diagnostics.persistence.coalesced += 1;
    return;
  }
  diagnostics.persistence.scheduled += 1;
  if (milestone(diagnostics.persistence.scheduled)) {
    console.info(
      `[terminal-rollout] persistence scheduled count=${diagnostics.persistence.scheduled}`,
    );
  }
}

/** Count one successful terminal-output persistence flush by bounded cause. */
export function recordTerminalPersistenceFlushSuccess(
  reason: TerminalPersistenceFlushReason,
): void {
  const counters = diagnostics.persistence.flushes[reason];
  counters.attempts += 1;
  counters.successes += 1;
  if (milestone(counters.successes)) {
    console.info(
      `[terminal-rollout] persistence flush reason=${reason} result=success count=${counters.successes}`,
    );
  }
}

/** Count one failed terminal-output persistence flush by bounded cause/error kind. */
export function recordTerminalPersistenceFlushError(
  reason: TerminalPersistenceFlushReason,
  error: unknown,
): void {
  const counters = diagnostics.persistence.flushes[reason];
  counters.attempts += 1;
  counters.errors += 1;
  const kind = errorKind(error);
  diagnostics.persistence.lastErrorKind = kind;
  console.warn(`[terminal-rollout] persistence flush reason=${reason} result=error kind=${kind}`);
}

/** Structured snapshot for focused tests and future diagnostics endpoints. */
export function terminalRolloutDiagnostics(): TerminalRolloutDiagnostics {
  return structuredClone(diagnostics);
}

export function resetTerminalRolloutDiagnosticsForTest(): void {
  diagnostics = initialDiagnostics();
}
