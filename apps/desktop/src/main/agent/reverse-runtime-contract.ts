/**
 * Serializable contract for runtime primitives that remain owned by Node while
 * the automation conductor migrates to Rust. Validation/encoding only: no
 * transport, runtime call, event subscription, or cancellation happens here.
 */

export const RUNTIME_CREATE = "runtime.create";
export const RUNTIME_PROMPT = "runtime.prompt";
export const RUNTIME_ABORT = "runtime.abort";
export const RUNTIME_DISPOSE = "runtime.dispose";
export const RUNTIME_LIST_RUNS = "runtime.listRuns";
export const RUNTIME_BEGIN_HANDOFF = "runtime.beginHandoff";

export type ReverseRuntimeOperation =
  | typeof RUNTIME_CREATE
  | typeof RUNTIME_PROMPT
  | typeof RUNTIME_ABORT
  | typeof RUNTIME_DISPOSE
  | typeof RUNTIME_LIST_RUNS
  | typeof RUNTIME_BEGIN_HANDOFF;

export type ReverseRuntimeContractErrorCode =
  | "unknown-operation"
  | "invalid-params"
  | "invalid-request"
  | "invalid-event"
  | "invalid-result"
  | "invalid-correlation"
  | "invalid-envelope";

export class ReverseRuntimeContractError extends Error {
  readonly code: ReverseRuntimeContractErrorCode;

  constructor(code: ReverseRuntimeContractErrorCode) {
    super(code);
    this.code = code;
  }
}

type JsonObject = Record<string, unknown>;

const operations = new Set<ReverseRuntimeOperation>([
  RUNTIME_CREATE,
  RUNTIME_PROMPT,
  RUNTIME_ABORT,
  RUNTIME_DISPOSE,
  RUNTIME_LIST_RUNS,
  RUNTIME_BEGIN_HANDOFF,
]);

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(value: unknown, code: ReverseRuntimeContractErrorCode): JsonObject {
  if (!isObject(value)) throw new ReverseRuntimeContractError(code);
  return value;
}

function requiredString(object: JsonObject, key: string): void {
  const value = object[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ReverseRuntimeContractError("invalid-params");
  }
}

function optionalString(object: JsonObject, key: string): void {
  if (!(key in object)) return;
  if (typeof object[key] !== "string") throw new ReverseRuntimeContractError("invalid-params");
}

function optionalNullableString(object: JsonObject, key: string): void {
  if (!(key in object) || object[key] === null) return;
  if (typeof object[key] !== "string") throw new ReverseRuntimeContractError("invalid-params");
}

function optionalType(
  object: JsonObject,
  key: string,
  predicate: (value: unknown) => boolean,
): void {
  if (!(key in object)) return;
  if (!predicate(object[key])) throw new ReverseRuntimeContractError("invalid-params");
}

function rejectUnknown(object: JsonObject, allowed: string[]): void {
  if (!Object.keys(object).every((key) => allowed.includes(key))) {
    throw new ReverseRuntimeContractError("invalid-params");
  }
}

function validateCreate(params: JsonObject): void {
  rejectUnknown(params, [
    "id",
    "workspaceId",
    "cwd",
    "title",
    "model",
    "thinkingVariant",
    "agentId",
    "parentSessionId",
    "subagentTask",
    "subagentType",
    "subagentReadOnly",
    "subagentWorktree",
  ]);
  requiredString(params, "workspaceId");
  requiredString(params, "cwd");
  requiredString(params, "title");
  for (const key of [
    "id",
    "model",
    "thinkingVariant",
    "agentId",
    "parentSessionId",
    "subagentTask",
    "subagentType",
  ]) {
    optionalString(params, key);
  }
  optionalType(params, "subagentReadOnly", (value) => typeof value === "boolean");
  optionalType(params, "subagentWorktree", isObject);
}

function validatePrompt(params: JsonObject): void {
  rejectUnknown(params, [
    "sessionId",
    "message",
    "context",
    "delivery",
    "userMessageId",
    "attachments",
    "skills",
    "mode",
    "model",
    "thinkingLevel",
    "thinkingVariant",
    "planId",
  ]);
  requiredString(params, "sessionId");
  if (typeof params.message !== "string" || !Array.isArray(params.context)) {
    throw new ReverseRuntimeContractError("invalid-params");
  }
  for (const key of ["userMessageId", "thinkingLevel", "thinkingVariant", "planId"]) {
    optionalString(params, key);
  }
  optionalType(params, "attachments", Array.isArray);
  optionalType(params, "skills", Array.isArray);
  if ("delivery" in params && !["normal", "steer", "follow-up"].includes(String(params.delivery))) {
    throw new ReverseRuntimeContractError("invalid-params");
  }
  if ("mode" in params && !["build", "plan"].includes(String(params.mode))) {
    throw new ReverseRuntimeContractError("invalid-params");
  }
  optionalNullableString(params, "model");
}

function validateSessionParams(params: JsonObject): void {
  rejectUnknown(params, ["sessionId"]);
  requiredString(params, "sessionId");
}

function validateBeginHandoffParams(params: JsonObject): void {
  rejectUnknown(params, ["sessionId", "executionId", "promptUserMessageId"]);
  for (const key of ["sessionId", "executionId", "promptUserMessageId"]) {
    requiredString(params, key);
  }
}

export function validateOperationParams(operation: ReverseRuntimeOperation, params: unknown): void {
  const object = asObject(params, "invalid-params");
  if (operation === RUNTIME_CREATE) {
    validateCreate(object);
    return;
  }
  if (operation === RUNTIME_PROMPT) {
    validatePrompt(object);
    return;
  }
  if (operation === RUNTIME_BEGIN_HANDOFF) {
    validateBeginHandoffParams(object);
    return;
  }
  validateSessionParams(object);
}

export function runtimeRequest(operation: ReverseRuntimeOperation, params: unknown) {
  validateOperationParams(operation, params);
  return { operation, params };
}

export function parseRuntimeRequest(value: unknown) {
  const object = asObject(value, "invalid-request");
  if (!Object.keys(object).every((key) => ["operation", "params"].includes(key))) {
    throw new ReverseRuntimeContractError("invalid-request");
  }
  const operation = object.operation;
  if (typeof operation !== "string" || !operations.has(operation as ReverseRuntimeOperation)) {
    throw new ReverseRuntimeContractError("unknown-operation");
  }
  return runtimeRequest(operation as ReverseRuntimeOperation, object.params ?? null);
}

/**
 * Validates the JSON result boundary for an operation without owning or invoking it.
 * Large session/run objects intentionally retain additive fields.
 */
export function validateOperationResult(operation: ReverseRuntimeOperation, value: unknown): void {
  const invalid = (): never => {
    throw new ReverseRuntimeContractError("invalid-result");
  };
  if (operation === RUNTIME_CREATE) {
    const object = asObject(value, "invalid-result");
    for (const key of ["id", "workspaceId", "title", "cwd", "status", "createdAt", "updatedAt"]) {
      if (typeof object[key] !== "string" || object[key].length === 0) invalid();
    }
    return;
  }
  if (operation === RUNTIME_PROMPT) {
    try {
      validatePromptResult(value);
    } catch {
      invalid();
    }
    return;
  }
  if (operation === RUNTIME_ABORT) {
    const object = asObject(value, "invalid-result");
    const restored = object.restored;
    if (!Array.isArray(restored)) invalid();
    for (const entry of restored as unknown[]) {
      if (!isObject(entry) || typeof entry.text !== "string" || !Array.isArray(entry.attachments)) {
        invalid();
      }
    }
    return;
  }
  if (operation === RUNTIME_BEGIN_HANDOFF) {
    validateBeginHandoffResult(value);
    return;
  }
  if (operation === RUNTIME_DISPOSE) {
    if (value !== null) invalid();
    return;
  }
  if (!Array.isArray(value)) invalid();
  const runs = value as unknown[];
  for (const run of runs) {
    if (!isObject(run)) invalid();
    const runObject = run as JsonObject;
    for (const key of ["id", "sessionId", "prompt", "status", "startedAt"]) {
      if (typeof runObject[key] !== "string" || runObject[key].length === 0) invalid();
    }
  }
}

function validateBeginHandoffResult(value: unknown): void {
  const object = asObject(value, "invalid-result");
  if (
    !Object.keys(object).every((key) =>
      ["runtimeInstanceId", "session", "inFlight", "run", "questionPending"].includes(key),
    )
  ) {
    throw new ReverseRuntimeContractError("invalid-result");
  }
  if (typeof object.runtimeInstanceId !== "string" || object.runtimeInstanceId.length === 0) {
    throw new ReverseRuntimeContractError("invalid-result");
  }
  if (typeof object.questionPending !== "boolean") {
    throw new ReverseRuntimeContractError("invalid-result");
  }
  if (object.session !== null) {
    const session = asObject(object.session, "invalid-result");
    if (typeof session.id !== "string" || session.id.length === 0) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
    if (typeof session.status !== "string" || session.status.length === 0) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
  }
  if (object.inFlight !== null) {
    const inFlight = asObject(object.inFlight, "invalid-result");
    if (
      !Object.keys(inFlight).every((key) =>
        ["operation", "executionId", "automationSessionId", "promptUserMessageId"].includes(key),
      )
    ) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
    if (
      ![RUNTIME_CREATE, RUNTIME_PROMPT, RUNTIME_ABORT, RUNTIME_DISPOSE].includes(
        inFlight.operation as ReverseRuntimeOperation,
      )
    ) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
    for (const key of ["executionId", "automationSessionId", "promptUserMessageId"]) {
      if (typeof inFlight[key] !== "string" || inFlight[key].length === 0) {
        throw new ReverseRuntimeContractError("invalid-result");
      }
    }
  }
  if (object.run !== null) {
    const run = asObject(object.run, "invalid-result");
    for (const key of ["id", "sessionId", "prompt", "status", "startedAt"]) {
      if (typeof run[key] !== "string" || run[key].length === 0) {
        throw new ReverseRuntimeContractError("invalid-result");
      }
    }
    if (!["running", "completed", "failed", "blocked", "cancelled"].includes(String(run.status))) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
    if (
      "userMessageId" in run &&
      run.userMessageId !== null &&
      typeof run.userMessageId !== "string"
    ) {
      throw new ReverseRuntimeContractError("invalid-result");
    }
  }
}

function validateAutomationCorrelation(value: unknown): JsonObject {
  const correlation = asObject(value, "invalid-correlation");
  if (
    !Object.keys(correlation).every((key) =>
      ["executionId", "automationSessionId", "ownerInstanceId", "ownerEpoch"].includes(key),
    )
  ) {
    throw new ReverseRuntimeContractError("invalid-correlation");
  }
  for (const key of ["executionId", "automationSessionId", "ownerInstanceId"]) {
    if (typeof correlation[key] !== "string" || correlation[key].length === 0) {
      throw new ReverseRuntimeContractError("invalid-correlation");
    }
  }
  if (
    typeof correlation.ownerEpoch !== "number" ||
    !Number.isSafeInteger(correlation.ownerEpoch) ||
    correlation.ownerEpoch <= 0
  ) {
    throw new ReverseRuntimeContractError("invalid-correlation");
  }
  if (correlation.automationSessionId === correlation.executionId) {
    throw new ReverseRuntimeContractError("invalid-correlation");
  }
  return correlation;
}

function automationPromptUserMessageId(correlation: JsonObject): string {
  return `automation:${String(correlation.executionId)}`;
}

function canonicalAutomationParams(
  operation: ReverseRuntimeOperation,
  correlation: JsonObject,
  params: unknown,
  requireCanonical: boolean,
): JsonObject {
  const object = asObject(params, "invalid-params");
  const canonical = { ...object };
  const sessionId = String(correlation.automationSessionId);
  const userMessageId = automationPromptUserMessageId(correlation);
  const setOrCheck = (key: string, expected: string): void => {
    if (canonical[key] === undefined) {
      if (requireCanonical) throw new ReverseRuntimeContractError("invalid-envelope");
      canonical[key] = expected;
      return;
    }
    if (canonical[key] !== expected) throw new ReverseRuntimeContractError("invalid-correlation");
  };

  if (operation === RUNTIME_CREATE) {
    validateCreate(object);
    setOrCheck("id", sessionId);
  } else if (operation === RUNTIME_PROMPT) {
    validatePrompt({ sessionId, ...object });
    setOrCheck("sessionId", sessionId);
    setOrCheck("userMessageId", userMessageId);
  } else if (operation === RUNTIME_BEGIN_HANDOFF) {
    rejectUnknown(object, ["sessionId", "executionId", "promptUserMessageId"]);
    setOrCheck("sessionId", sessionId);
    setOrCheck("executionId", String(correlation.executionId));
    setOrCheck("promptUserMessageId", userMessageId);
    validateBeginHandoffParams(canonical);
  } else {
    validateSessionParams({ sessionId, ...object });
    setOrCheck("sessionId", sessionId);
  }
  return canonical;
}

/**
 * Encodes the pure correlation/idempotency envelope a future Rust automation
 * conductor will use for fenced reverse-runtime invocations. It canonicalizes
 * create/session ids and the deterministic automation prompt id, but performs
 * no transport or runtime call.
 */
export function automationRuntimeRequest(
  operation: ReverseRuntimeOperation,
  correlationInput: unknown,
  params: unknown,
): JsonObject {
  const correlation = validateAutomationCorrelation(correlationInput);
  const canonicalParams = canonicalAutomationParams(operation, correlation, params, false);
  return {
    type: "automation-runtime-invocation",
    operation,
    params: canonicalParams,
    correlation,
    idempotency: {
      sessionId: correlation.automationSessionId,
      userMessageId: automationPromptUserMessageId(correlation),
    },
  };
}

export function parseAutomationRuntimeRequest(value: unknown): JsonObject {
  const envelope = asObject(value, "invalid-envelope");
  if (
    !Object.keys(envelope).every((key) =>
      ["type", "operation", "params", "correlation", "idempotency"].includes(key),
    ) ||
    !["type", "operation", "params", "correlation", "idempotency"].every(
      (key) => key in envelope,
    ) ||
    envelope.type !== "automation-runtime-invocation"
  ) {
    throw new ReverseRuntimeContractError("invalid-envelope");
  }
  const operation = envelope.operation;
  if (typeof operation !== "string") {
    throw new ReverseRuntimeContractError("invalid-envelope");
  }
  if (!operations.has(operation as ReverseRuntimeOperation)) {
    throw new ReverseRuntimeContractError("unknown-operation");
  }
  const correlation = validateAutomationCorrelation(envelope.correlation);
  const idempotency = asObject(envelope.idempotency, "invalid-envelope");
  if (!Object.keys(idempotency).every((key) => ["sessionId", "userMessageId"].includes(key))) {
    throw new ReverseRuntimeContractError("invalid-envelope");
  }
  if (
    idempotency.sessionId !== correlation.automationSessionId ||
    idempotency.userMessageId !== automationPromptUserMessageId(correlation)
  ) {
    throw new ReverseRuntimeContractError("invalid-envelope");
  }
  const params = canonicalAutomationParams(
    operation as ReverseRuntimeOperation,
    correlation,
    envelope.params ?? null,
    true,
  );
  return { ...envelope, operation, params, correlation, idempotency };
}

function validatePromptResult(value: unknown): void {
  const object = asObject(value, "invalid-event");
  if (!Object.keys(object).every((key) => ["finalText", "outcome", "error"].includes(key))) {
    throw new ReverseRuntimeContractError("invalid-event");
  }
  if (!["ok", "failed", "aborted", "blocked"].includes(String(object.outcome))) {
    throw new ReverseRuntimeContractError("invalid-event");
  }
  for (const key of ["finalText", "error"]) {
    if (key in object && typeof object[key] !== "string") {
      throw new ReverseRuntimeContractError("invalid-event");
    }
  }
}

export function parseRuntimeEvent(value: unknown) {
  const object = asObject(value, "invalid-event");
  if (object.type === "turnSettled") {
    if (
      !Object.keys(object).every((key) => ["type", "sessionId", "origin", "result"].includes(key))
    ) {
      throw new ReverseRuntimeContractError("invalid-event");
    }
    if (typeof object.sessionId !== "string" || object.sessionId.length === 0) {
      throw new ReverseRuntimeContractError("invalid-event");
    }
    if (!["prompt", "plan-build"].includes(String(object.origin))) {
      throw new ReverseRuntimeContractError("invalid-event");
    }
    validatePromptResult(object.result);
    return value;
  }
  if (object.type === "questionPending") {
    if (!Object.keys(object).every((key) => ["type", "sessionId"].includes(key))) {
      throw new ReverseRuntimeContractError("invalid-event");
    }
    if (typeof object.sessionId !== "string" || object.sessionId.length === 0) {
      throw new ReverseRuntimeContractError("invalid-event");
    }
    return value;
  }
  throw new ReverseRuntimeContractError("invalid-event");
}
