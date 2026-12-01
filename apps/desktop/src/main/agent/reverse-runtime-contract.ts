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

export type ReverseRuntimeOperation =
  | typeof RUNTIME_CREATE
  | typeof RUNTIME_PROMPT
  | typeof RUNTIME_ABORT
  | typeof RUNTIME_DISPOSE
  | typeof RUNTIME_LIST_RUNS;

export type ReverseRuntimeContractErrorCode =
  | "unknown-operation"
  | "invalid-params"
  | "invalid-request"
  | "invalid-event"
  | "invalid-result";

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
