type JsonObject = Record<string, unknown>;

const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Pure shadow scheduler-tick owner. It composes scan/admission capability
 * outputs, lease state, and lifecycle events into timer, publication,
 * runtime-start, and cancellation effects without owning real timers, store
 * writes, runtime calls, IPC, subscriptions, or production behavior.
 */
export function translateSchedulerTick(context: unknown, input: unknown): JsonObject {
  const contextObject = validateContext(context);
  const inputObject = asObject(input, "invalid-input");
  rejectUnknown(inputObject, ["type", "now", "scanMissed", "scanDue", "admitDue"], "invalid-input");
  const operation = requiredString(inputObject, "type", "invalid-input");
  const now = requiredString(inputObject, "now", "invalid-input");
  parseInstant(now);
  if (operation === "wake") return translateWake(contextObject, inputObject, now);
  if (operation === "tick") return translateTick(contextObject, inputObject, now);
  if (operation === "windowClosed") return translateCloseOrStop(contextObject, false);
  if (operation === "stop") return translateCloseOrStop(contextObject, true);
  throw new Error("invalid-input");
}

function translateWake(context: JsonObject, input: JsonObject, now: string): JsonObject {
  if (input.admitDue !== undefined && input.admitDue !== null) throw new Error("invalid-input");
  const scanMissed = validateScanMissed(objectField(input, "scanMissed", "invalid-input"), now);
  const scanDue = validateScanDue(objectField(input, "scanDue", "invalid-input"), now);
  if (!isOpen(context)) return inactiveResult("wake", context);
  if ((scanDue.actions as unknown[]).length !== 0) throw new Error("invalid-scan-due");
  const effects: JsonObject[] = [];
  const publications: JsonObject[] = [];
  for (const interval of scanMissed.intervals as JsonObject[]) {
    effects.push({ type: "recordMissedInterval", interval });
    publications.push({
      type: "publishExecution",
      source: "missed-record",
      automationId: interval.automationId,
      triggerKey: `missed:${interval.automationId}:${interval.first}:${interval.last}`,
    });
  }
  const timer = scheduleTimer(effects, now, scanDue.nextWakeAt);
  return result(
    "wake",
    true,
    effects,
    publications,
    [],
    timer,
    { action: "none" },
    schedulerState(true, false, timer.timerAt),
  );
}

function translateTick(context: JsonObject, input: JsonObject, now: string): JsonObject {
  if (input.scanMissed !== undefined && input.scanMissed !== null) throw new Error("invalid-input");
  const scanDue = validateScanDue(objectField(input, "scanDue", "invalid-input"), now);
  const admitDue = validateAdmitDue(objectField(input, "admitDue", "invalid-input"), now);
  if (admitDue.nextWakeAt !== scanDue.nextWakeAt) throw new Error("inconsistent-next-wake");
  if (!isOpen(context)) return inactiveResult("tick", context);

  const claims = admitDue.claims as JsonObject[];
  const runtimeIds = (admitDue.runtimeStarts as JsonObject[]).map((start) => {
    if (typeof start.executionId !== "string" || start.executionId.length === 0) {
      throw new Error("invalid-admit-due");
    }
    return start.executionId;
  });
  const claimedIds = claims
    .filter((claim) => claim.kind === "claimed")
    .map((claim) => (claim.execution as JsonObject | undefined)?.id)
    .filter((id): id is string => typeof id === "string");
  if (JSON.stringify(claimedIds) !== JSON.stringify(runtimeIds)) {
    throw new Error("inconsistent-runtime-starts");
  }

  const effects: JsonObject[] = [];
  const publications: JsonObject[] = [];
  const starts: JsonObject[] = [];
  for (const claim of claims) {
    const execution = claim.execution as JsonObject | undefined;
    if (execution) {
      const publish = {
        type: "publishExecution",
        source: "claim",
        executionId: execution.id,
        claimKind: claim.kind,
      };
      effects.push(publish);
      publications.push(publish);
    }
    if (claim.kind === "claimed") {
      const executionId = execution?.id;
      if (typeof executionId !== "string") throw new Error("invalid-admit-due");
      effects.push({ type: "runtimeStart", executionId });
      starts.push({ executionId });
    }
  }
  for (const missed of admitDue.missed as JsonObject[]) {
    const publish = {
      type: "publishExecution",
      source: "admission-missed-record",
      executionId: missed.id,
    };
    effects.push(publish);
    publications.push(publish);
  }
  const timer = scheduleTimer(effects, now, admitDue.nextWakeAt);
  return result(
    "tick",
    true,
    effects,
    publications,
    starts,
    timer,
    { action: "none" },
    schedulerState(true, false, timer.timerAt),
  );
}

function translateCloseOrStop(context: JsonObject, stop: boolean): JsonObject {
  const operation = stop ? "stop" : "windowClosed";
  const reason = stop
    ? "Praxis is shutting down; automation cancelled."
    : "Praxis window closed; automation cancelled.";
  const lease = context.activeLease as JsonObject;
  const effects: JsonObject[] = [{ type: "clearTimer" }];
  const publications: JsonObject[] = [];
  const occupied = lease.occupied === true;
  const canCancel = occupied && lease.terminalizing !== true && lease.cancellationReason === null;
  let leasePlan: JsonObject;
  if (canCancel) {
    const executionId = lease.executionId;
    effects.push({
      type: "cancelActive",
      executionId,
      reason,
      persistsStatus: "cancelling",
      publishesExecution: true,
      clearsDeadline: true,
    });
    publications.push({ type: "publishExecution", source: "cancellation", executionId });
    if (typeof lease.sessionId === "string") {
      effects.push({ type: "runtimeAbort", sessionId: lease.sessionId });
    }
    leasePlan = {
      action: "cancelActive",
      executionId,
      reason,
      persistsCancelling: true,
      publishExecution: true,
      runtimeAbort: lease.sessionId,
    };
  } else {
    if (stop && !occupied) effects.push({ type: "removeRuntimeListeners" });
    leasePlan = { action: stop && !occupied ? "removeRuntimeListeners" : "none" };
  }
  return result(
    operation,
    true,
    effects,
    publications,
    [],
    { action: "clear", at: null, delayMs: null, clamped: false, timerAt: null },
    leasePlan,
    schedulerState(false, stop, null),
  );
}

function validateContext(value: unknown): JsonObject {
  const context = asObject(value, "invalid-context");
  rejectUnknown(context, ["windowOpen", "stopped", "timerAt", "activeLease"], "invalid-context");
  if (typeof context.windowOpen !== "boolean" || typeof context.stopped !== "boolean") {
    throw new Error("invalid-context");
  }
  if (context.timerAt !== null) {
    if (typeof context.timerAt !== "string") throw new Error("invalid-context");
    parseInstant(context.timerAt);
  }
  const lease = asObject(context.activeLease, "invalid-context");
  rejectUnknown(
    lease,
    [
      "executionId",
      "automationId",
      "phase",
      "occupied",
      "terminalizing",
      "admission",
      "sessionId",
      "cancellationReason",
      "serviceOpen",
    ],
    "invalid-context",
  );
  if (
    typeof lease.occupied !== "boolean" ||
    typeof lease.terminalizing !== "boolean" ||
    typeof lease.serviceOpen !== "boolean" ||
    ![
      "free",
      "reserved",
      "starting",
      "attached",
      "cancelling",
      "terminalizing",
      "released",
    ].includes(lease.phase as string) ||
    !["pending", "settled"].includes(lease.admission as string)
  ) {
    throw new Error("invalid-context");
  }
  for (const key of ["sessionId", "cancellationReason", "executionId", "automationId"]) {
    const item = lease[key];
    if (item !== null && (typeof item !== "string" || item.length === 0)) {
      throw new Error("invalid-context");
    }
  }
  if (
    lease.occupied === true &&
    (typeof lease.executionId !== "string" ||
      lease.executionId.length === 0 ||
      typeof lease.automationId !== "string" ||
      lease.automationId.length === 0)
  ) {
    throw new Error("invalid-context");
  }
  if (lease.serviceOpen !== context.windowOpen) throw new Error("invalid-context");
  return context;
}

function validateScanMissed(scan: JsonObject, now: string): JsonObject {
  rejectUnknown(scan, ["now", "intervals"], "invalid-scan-missed");
  if (scan.now !== now) throw new Error("inconsistent-now");
  if (!Array.isArray(scan.intervals)) throw new Error("invalid-scan-missed");
  for (const raw of scan.intervals) {
    const interval = asObject(raw, "invalid-scan-missed");
    rejectUnknown(
      interval,
      ["automationId", "expectedRevision", "first", "last", "count", "nextOccurrenceAt", "through"],
      "invalid-scan-missed",
    );
    if (
      typeof interval.automationId !== "string" ||
      interval.automationId.length === 0 ||
      typeof interval.expectedRevision !== "number" ||
      !Number.isInteger(interval.expectedRevision) ||
      typeof interval.count !== "number" ||
      !Number.isInteger(interval.count) ||
      interval.count <= 0
    ) {
      throw new Error("invalid-scan-missed");
    }
    for (const key of ["first", "last", "through"]) {
      if (typeof interval[key] !== "string") throw new Error("invalid-scan-missed");
      parseInstant(interval[key] as string);
    }
    if (interval.nextOccurrenceAt !== null) {
      if (typeof interval.nextOccurrenceAt !== "string") throw new Error("invalid-scan-missed");
      parseInstant(interval.nextOccurrenceAt);
    }
  }
  return scan;
}

function validateScanDue(scan: JsonObject, now: string): JsonObject {
  rejectUnknown(scan, ["now", "actions", "nextWakeAt"], "invalid-scan-due");
  if (scan.now !== now) throw new Error("inconsistent-now");
  if (!Array.isArray(scan.actions)) throw new Error("invalid-scan-due");
  for (const raw of scan.actions) {
    const action = asObject(raw, "invalid-scan-due");
    rejectUnknown(
      action,
      [
        "automationId",
        "expectedRevision",
        "triggerKey",
        "triggerKind",
        "scheduledFor",
        "nextOccurrenceAt",
        "occurredAt",
      ],
      "invalid-scan-due",
    );
    if (
      action.triggerKind !== "scheduled" ||
      typeof action.automationId !== "string" ||
      action.automationId.length === 0
    ) {
      throw new Error("invalid-scan-due");
    }
  }
  if (scan.nextWakeAt !== null) {
    if (typeof scan.nextWakeAt !== "string") throw new Error("invalid-scan-due");
    parseInstant(scan.nextWakeAt);
  }
  return scan;
}

function validateAdmitDue(admit: JsonObject, now: string): JsonObject {
  rejectUnknown(
    admit,
    ["now", "claims", "runtimeStarts", "missed", "nextWakeAt"],
    "invalid-admit-due",
  );
  if (admit.now !== now) throw new Error("inconsistent-now");
  if (
    !Array.isArray(admit.claims) ||
    !Array.isArray(admit.runtimeStarts) ||
    !Array.isArray(admit.missed)
  ) {
    throw new Error("invalid-admit-due");
  }
  for (const raw of admit.claims) {
    const claim = asObject(raw, "invalid-admit-due");
    rejectUnknown(claim, ["automationId", "triggerKey", "kind", "execution"], "invalid-admit-due");
    if (
      !["claimed", "skipped", "duplicate", "stale", "disabled", "not-due"].includes(
        claim.kind as string,
      ) ||
      typeof claim.automationId !== "string" ||
      claim.automationId.length === 0 ||
      typeof claim.triggerKey !== "string" ||
      claim.triggerKey.length === 0
    ) {
      throw new Error("invalid-admit-due");
    }
    if (claim.execution !== undefined && claim.execution !== null) {
      const execution = asObject(claim.execution, "invalid-admit-due");
      if (typeof execution.id !== "string" || execution.id.length === 0) {
        throw new Error("invalid-admit-due");
      }
    }
  }
  for (const raw of admit.missed) {
    const missed = asObject(raw, "invalid-admit-due");
    if (typeof missed.id !== "string" || missed.id.length === 0)
      throw new Error("invalid-admit-due");
  }
  if ((admit.missed as unknown[]).length !== 0) {
    throw new Error("unsupported-admission-missed-ordering");
  }
  if (admit.nextWakeAt !== null) {
    if (typeof admit.nextWakeAt !== "string") throw new Error("invalid-admit-due");
    parseInstant(admit.nextWakeAt);
  }
  return admit;
}

function scheduleTimer(effects: JsonObject[], now: string, nextWake: unknown): JsonObject {
  effects.push({ type: "clearTimer" });
  if (nextWake === null) {
    return { action: "none", at: null, delayMs: null, clamped: false, timerAt: null };
  }
  const at = nextWake as string;
  const raw = parseInstant(at) - parseInstant(now);
  const delayMs = Math.max(0, Math.min(MAX_TIMEOUT_MS, raw));
  const clamped = raw !== delayMs;
  effects.push({ type: "scheduleTimer", at, delayMs, clamped });
  return { action: "schedule", at, delayMs, clamped, timerAt: at };
}

function inactiveResult(operation: string, context: JsonObject): JsonObject {
  return result(
    operation,
    false,
    [],
    [],
    [],
    { action: "none", at: null, delayMs: null, clamped: false, timerAt: context.timerAt },
    { action: "none" },
    schedulerState(context.windowOpen === true, context.stopped === true, context.timerAt),
  );
}

function result(
  operation: string,
  accepted: boolean,
  effects: JsonObject[],
  publications: JsonObject[],
  starts: JsonObject[],
  timer: JsonObject,
  lease: JsonObject,
  state: JsonObject,
): JsonObject {
  return {
    operation,
    accepted,
    effects,
    publicationOrder: publications,
    runtimeStartOrder: starts,
    timerPlan: timer,
    leasePlan: lease,
    schedulerState: state,
    guards: {
      noRealTimers: true,
      noStoreWrites: true,
      noRuntimeCalls: true,
      noIpc: true,
      asyncRuntimeStartOverlap: true,
      scheduleAfterTickFinally: true,
    },
  };
}

function schedulerState(windowOpen: boolean, stopped: boolean, timerAt: unknown): JsonObject {
  return { windowOpen, stopped, timerAt };
}

function isOpen(context: JsonObject): boolean {
  return context.windowOpen === true && context.stopped !== true;
}

function parseInstant(value: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error("invalid-instant");
  return parsed;
}

function objectField(value: JsonObject, key: string, error: string): JsonObject {
  return asObject(value[key], error);
}

function asObject(value: unknown, error: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(error);
  return value as JsonObject;
}

function requiredString(value: JsonObject, key: string, error: string): string {
  const item = value[key];
  if (typeof item !== "string" || item.length === 0) throw new Error(error);
  return item;
}

function rejectUnknown(value: JsonObject, allowed: string[], error: string): void {
  if (!Object.keys(value).every((key) => allowed.includes(key))) throw new Error(error);
}
