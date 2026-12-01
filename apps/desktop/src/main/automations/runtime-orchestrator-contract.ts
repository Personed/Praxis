type JsonObject = Record<string, unknown>;

type Translation = {
  ledgerOps: JsonObject[];
  effects: JsonObject[];
  ignored?: string;
};

/**
 * Pure serializable translation boundary for a future Rust automation conductor.
 * It maps reverse-runtime results/events plus persistence confirmations to ledger
 * operation plans and follow-up effects. `sessionId`/`executionId` on operation
 * envelopes are conductor correlation metadata, not runtime result payload fields.
 * It never invokes runtime, transport, timers, IPC, or the store.
 */
export function translateRuntimeInput(lease: unknown, input: unknown): Translation {
  const leaseObject = asObject(lease, "invalid-lease");
  const inputObject = asObject(input, "invalid-input");
  const type = requiredString(inputObject, "type");
  if (type === "operationResult") return translateOperationResult(leaseObject, inputObject);
  if (type === "conductorResult") return translateConductorResult(leaseObject, inputObject);
  if (type === "runtimeEvent") return translateRuntimeEvent(leaseObject, inputObject);
  if (type === "storeResult") return translateStoreResult(leaseObject, inputObject);
  throw new Error("invalid-input");
}

function translateOperationResult(lease: JsonObject, input: JsonObject): Translation {
  rejectUnknown(input, ["type", "operation", "sessionId", "executionId", "ok", "result", "error"]);
  const ok = input.ok;
  if (typeof ok !== "boolean") throw new Error("invalid-input");
  switch (requiredString(input, "operation")) {
    case "runtime.create":
      return translateCreate(lease, input, ok);
    case "runtime.prompt":
      return translatePrompt(lease, input, ok);
    case "runtime.abort":
      return translateAbort(lease, input, ok);
    case "runtime.dispose":
      return translateDispose(lease, input, ok);
    case "runtime.listRuns":
      return translateListRuns(lease, input, ok);
    default:
      throw new Error("invalid-operation");
  }
}

function translateCreate(lease: JsonObject, input: JsonObject, ok: boolean): Translation {
  if (ok) {
    if (!occupied(lease)) return ignored("stale-create");
    if (terminalizing(lease)) return ignored("terminalizing");
    if (leaseSession(lease) !== undefined) return ignored("duplicate-create");
    const result = objectAt(input, "result");
    const sessionId = requiredString(result, "id");
    if (sessionId.length === 0) throw new Error("invalid-result");
    return plan(
      [{ type: "sessionAttached", sessionId }],
      [{ type: "evaluatePreprompt", sessionId }],
    );
  }
  if (!occupied(lease) || terminalizing(lease) || leaseSession(lease) !== undefined) {
    return ignored("stale-create-failure");
  }
  const error = errorObject(input);
  const op: JsonObject = { type: "failBeforePrompt", message: requiredString(error, "message") };
  if (typeof error.code === "string") op.code = error.code;
  return plan([op], [{ type: "persistTerminal" }]);
}

function translatePrompt(lease: JsonObject, input: JsonObject, ok: boolean): Translation {
  if (!sessionMatches(lease, input)) return ignored("stale-session");
  if (terminalizing(lease)) return ignored("duplicate-terminal");
  let outcome: string;
  let error: string | undefined;
  if (ok) {
    const result = objectAt(input, "result");
    outcome = requiredString(result, "outcome");
    error = typeof result.error === "string" ? result.error : undefined;
  } else {
    const failure = errorObject(input);
    outcome = "failed";
    error = requiredString(failure, "message");
  }
  if (!["ok", "failed", "aborted", "blocked"].includes(outcome)) throw new Error("invalid-result");
  const op: JsonObject = { type: "turnSettled", outcome };
  if (error !== undefined) op.error = error;
  return plan([op], [{ type: "persistTerminal" }]);
}

function translateAbort(lease: JsonObject, input: JsonObject, ok: boolean): Translation {
  if (!sessionMatches(lease, input)) return ignored("stale-session");
  if (ok) return plan([], []);
  const error = errorObject(input);
  return plan([{ type: "cleanupFailed", message: requiredString(error, "message") }], []);
}

function translateDispose(lease: JsonObject, input: JsonObject, ok: boolean): Translation {
  if (!sessionMatches(lease, input)) return ignored("stale-session");
  if (ok) {
    if (!terminalizing(lease)) return ignored("unexpected-dispose");
    return plan([{ type: "cleanupSucceeded" }], [{ type: "persistTerminal" }]);
  }
  const error = errorObject(input);
  return plan([{ type: "cleanupFailed", message: requiredString(error, "message") }], []);
}

function translateListRuns(_lease: JsonObject, input: JsonObject, ok: boolean): Translation {
  const executionId = requiredString(input, "executionId");
  if (requiredString(input, "sessionId").length === 0 || executionId.length === 0) {
    throw new Error("invalid-input");
  }
  if (!ok) return ignored("best-effort-list-runs");
  if (!Array.isArray(input.result)) throw new Error("invalid-result");
  const last = input.result.at(-1);
  const runId = isObject(last) && typeof last.id === "string" ? last.id : undefined;
  if (runId === undefined) return ignored("empty-run-list");
  return plan([], [{ type: "attachRun", executionId, runId }]);
}

function translateConductorResult(lease: JsonObject, input: JsonObject): Translation {
  rejectUnknown(input, ["type", "operation", "sessionId", "ok", "error"]);
  if (requiredString(input, "operation") !== "validatePreprompt") {
    throw new Error("invalid-operation");
  }
  if (!sessionMatches(lease, input)) return ignored("stale-session");
  if (terminalizing(lease)) return ignored("duplicate-terminal");
  const sessionId = leaseSession(lease);
  if (sessionId === undefined) return ignored("stale-session");
  if (typeof input.ok !== "boolean") throw new Error("invalid-input");
  if (input.ok) {
    if (typeof lease.cancellationReason === "string" || lease.serviceOpen === false) {
      return plan(
        [{ type: "cancelAfterAttachBeforePrompt" }],
        [{ type: "runtimeDispose", sessionId }],
      );
    }
    return plan([], [{ type: "runtimePrompt", sessionId }]);
  }
  const error = errorObject(input);
  const op: JsonObject = { type: "failBeforePrompt", message: requiredString(error, "message") };
  if (typeof error.code === "string") op.code = error.code;
  return plan([op], [{ type: "runtimeDispose", sessionId }]);
}

function translateRuntimeEvent(lease: JsonObject, input: JsonObject): Translation {
  rejectUnknown(input, ["type", "event"]);
  const event = objectAt(input, "event");
  const sessionId = requiredString(event, "sessionId");
  if (leaseSession(lease) !== sessionId) return ignored("stale-session");
  const type = requiredString(event, "type");
  if (type === "questionPending") {
    rejectUnknown(event, ["type", "sessionId"]);
    if (terminalizing(lease)) return ignored("terminalizing");
    return plan([{ type: "questionPending", sessionId }], []);
  }
  if (type !== "turnSettled") throw new Error("invalid-event");
  rejectUnknown(event, ["type", "sessionId", "result"]);
  if (terminalizing(lease)) return ignored("duplicate-terminal");
  const result = objectAt(event, "result");
  const outcome = requiredString(result, "outcome");
  if (!["ok", "failed", "aborted", "blocked"].includes(outcome)) throw new Error("invalid-event");
  const op: JsonObject = { type: "turnSettled", outcome };
  if (typeof result.error === "string") op.error = result.error;
  return plan([op], [{ type: "persistTerminal" }]);
}

function translateStoreResult(lease: JsonObject, input: JsonObject): Translation {
  rejectUnknown(input, ["type", "operation", "ok", "error"]);
  if (requiredString(input, "operation") !== "persistTerminal")
    throw new Error("invalid-operation");
  if (!occupied(lease) || !terminalizing(lease)) return ignored("unexpected-terminal-persistence");
  if (typeof input.ok !== "boolean") throw new Error("invalid-input");
  if (input.ok) {
    const sessionId = leaseSession(lease);
    return plan(
      [{ type: "terminalPersisted" }],
      sessionId === undefined ? [] : [{ type: "runtimeListRuns", sessionId }],
    );
  }
  const error = errorObject(input);
  return plan([{ type: "terminalPersistFailed", message: requiredString(error, "message") }], []);
}

function plan(ledgerOps: JsonObject[], effects: JsonObject[]): Translation {
  return { ledgerOps, effects };
}

function ignored(reason: string): Translation {
  return { ledgerOps: [], effects: [], ignored: reason };
}

function occupied(lease: JsonObject): boolean {
  return lease.occupied === true;
}

function terminalizing(lease: JsonObject): boolean {
  return lease.terminalizing === true;
}

function leaseSession(lease: JsonObject): string | undefined {
  return typeof lease.sessionId === "string" ? lease.sessionId : undefined;
}

function sessionMatches(lease: JsonObject, input: JsonObject): boolean {
  return typeof input.sessionId === "string" && leaseSession(lease) === input.sessionId;
}

function errorObject(input: JsonObject): JsonObject {
  if (!isObject(input.error)) throw new Error("invalid-error");
  return input.error;
}

function objectAt(input: JsonObject, key: string): JsonObject {
  const value = input[key];
  if (!isObject(value)) throw new Error("invalid-input");
  return value;
}

function requiredString(input: JsonObject, key: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error("invalid-input");
  return value;
}

function asObject(value: unknown, error: string): JsonObject {
  if (!isObject(value)) throw new Error(error);
  return value;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknown(input: JsonObject, allowed: string[]): void {
  if (!Object.keys(input).every((key) => allowed.includes(key))) throw new Error("invalid-input");
}
