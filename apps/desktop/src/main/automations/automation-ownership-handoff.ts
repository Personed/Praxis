type JsonObject = Record<string, unknown>;

/**
 * Pure shadow ownership/fencing lifecycle for a future automation conductor.
 * It plans owner acquisition, takeover, heartbeat, fencing, runtime-handoff
 * barrier, and shutdown effects without owning timers, transport, SQLite
 * writes, runtime calls, IPC, or production behavior.
 */
export function translateOwnershipHandoff(context: unknown, input: unknown): JsonObject {
  const state = validateContext(context);
  const operationInput = asObject(input, "invalid-input");
  rejectUnknown(operationInput, ["type", "fenceResult", "handoffResult"], "invalid-input");
  const operation = requiredString(operationInput, "type", "invalid-input");

  if (operation === "startup") {
    rejectPresent(operationInput, ["fenceResult", "handoffResult"]);
    return startup(state);
  }
  if (operation === "tick") {
    rejectPresent(operationInput, ["fenceResult", "handoffResult"]);
    return tick(state);
  }
  if (operation === "fenceResult") {
    rejectPresent(operationInput, ["handoffResult"]);
    return fenceResult(state, requiredString(operationInput, "fenceResult", "invalid-input"));
  }
  if (operation === "runtimeHandoff") {
    rejectPresent(operationInput, ["fenceResult"]);
    return runtimeHandoff(state, requiredString(operationInput, "handoffResult", "invalid-input"));
  }
  if (operation === "handoff") {
    rejectPresent(operationInput, ["fenceResult", "handoffResult"]);
    return handoff(state);
  }
  if (operation === "stop") {
    rejectPresent(operationInput, ["fenceResult", "handoffResult"]);
    return stop(state);
  }
  throw new Error("invalid-input");
}

type Context = {
  now: string;
  nowMs: number;
  localInstanceId: string;
  ttlMs: number;
  storedOwner: Owner | undefined;
  localMode: string;
  localFence: string;
  localBarrier: string;
  localOwnerEpoch: number | undefined;
  activeControl: JsonObject | undefined;
};

type Owner = {
  instanceId: string;
  epoch: number;
  heartbeatAt: string;
  heartbeatMs: number;
  state: string;
};

function validateContext(value: unknown): Context {
  const context = asObject(value, "invalid-context");
  rejectUnknown(
    context,
    ["now", "localInstanceId", "heartbeatMs", "ttlMs", "storedOwner", "local", "activeControl"],
    "invalid-context",
  );
  const now = requiredString(context, "now", "invalid-context");
  const nowMs = parseInstant(now);
  if (Number.isNaN(nowMs)) throw new Error("invalid-context");
  const localInstanceId = requiredString(context, "localInstanceId", "invalid-context");
  if (localInstanceId.length === 0) throw new Error("invalid-context");
  const heartbeatMs = positiveInteger(context, "heartbeatMs", "invalid-context");
  const ttlMs = positiveInteger(context, "ttlMs", "invalid-context");
  if (heartbeatMs >= ttlMs) throw new Error("invalid-context");

  const storedOwner =
    context.storedOwner === undefined || context.storedOwner === null
      ? undefined
      : validateOwner(context.storedOwner);

  const local = asObject(context.local, "invalid-context");
  rejectUnknown(local, ["mode", "fence", "barrier", "ownerEpoch"], "invalid-context");
  const localMode = requiredString(local, "mode", "invalid-context");
  if (!["unowned", "owner", "standby", "stopped"].includes(localMode)) {
    throw new Error("invalid-context");
  }
  const localFence = requiredString(local, "fence", "invalid-context");
  if (!["not-started", "pending", "accepted", "unavailable", "stale"].includes(localFence)) {
    throw new Error("invalid-context");
  }
  const localBarrier = requiredString(local, "barrier", "invalid-context");
  if (
    ![
      "not-started",
      "pending-fence",
      "handoff-required",
      "recovering",
      "complete",
      "blocked",
    ].includes(localBarrier)
  ) {
    throw new Error("invalid-context");
  }
  let localOwnerEpoch: number | undefined;
  if (local.ownerEpoch !== undefined && local.ownerEpoch !== null) {
    if (
      typeof local.ownerEpoch !== "number" ||
      !Number.isInteger(local.ownerEpoch) ||
      local.ownerEpoch <= 0
    ) {
      throw new Error("invalid-context");
    }
    localOwnerEpoch = local.ownerEpoch;
  }
  if ((localMode === "owner") !== (localOwnerEpoch !== undefined)) {
    throw new Error("invalid-context");
  }

  const activeControl =
    context.activeControl === undefined || context.activeControl === null
      ? undefined
      : validateControl(context.activeControl);

  return {
    now,
    nowMs,
    localInstanceId,
    ttlMs,
    storedOwner,
    localMode,
    localFence,
    localBarrier,
    localOwnerEpoch,
    activeControl,
  };
}

function validateOwner(value: unknown): Owner {
  const owner = asObject(value, "invalid-owner");
  rejectUnknown(owner, ["ownerInstanceId", "ownerEpoch", "heartbeatAt", "state"], "invalid-owner");
  const instanceId = requiredString(owner, "ownerInstanceId", "invalid-owner");
  if (instanceId.length === 0) throw new Error("invalid-owner");
  const epoch = positiveInteger(owner, "ownerEpoch", "invalid-owner");
  const heartbeatAt = requiredString(owner, "heartbeatAt", "invalid-owner");
  const heartbeatMs = parseInstant(heartbeatAt);
  if (Number.isNaN(heartbeatMs)) throw new Error("invalid-owner");
  const state = requiredString(owner, "state", "invalid-owner");
  if (!["active", "handoff", "released"].includes(state)) throw new Error("invalid-owner");
  return { instanceId, epoch, heartbeatAt, heartbeatMs, state };
}

function validateControl(value: unknown): JsonObject {
  const control = asObject(value, "invalid-control");
  rejectUnknown(
    control,
    [
      "executionId",
      "ownerInstanceId",
      "ownerEpoch",
      "automationSessionId",
      "promptUserMessageId",
      "phase",
    ],
    "invalid-control",
  );
  const executionId = requiredString(control, "executionId", "invalid-control");
  const ownerInstanceId = requiredString(control, "ownerInstanceId", "invalid-control");
  const sessionId = requiredString(control, "automationSessionId", "invalid-control");
  const promptId = requiredString(control, "promptUserMessageId", "invalid-control");
  if (
    executionId.length === 0 ||
    ownerInstanceId.length === 0 ||
    sessionId.length === 0 ||
    promptId.length === 0
  ) {
    throw new Error("invalid-control");
  }
  positiveInteger(control, "ownerEpoch", "invalid-control");
  if (sessionId === executionId) throw new Error("invalid-control");
  if (promptId !== `automation:${executionId}`) throw new Error("invalid-control");
  if (
    ![
      "admitted",
      "create-requested",
      "attached",
      "prompt-requested",
      "cancelling",
      "terminalizing",
      "recovering",
    ].includes(requiredString(control, "phase", "invalid-control"))
  ) {
    throw new Error("invalid-control");
  }
  return { ...control };
}

function startup(context: Context): JsonObject {
  const owner = context.storedOwner;
  if (owner) {
    const expired = isExpired(context, owner);
    if (owner.state === "active" && owner.instanceId !== context.localInstanceId && !expired) {
      return output(
        "standby",
        ownerJson(owner),
        [],
        [],
        "standby",
        "not-started",
        "blocked",
        context,
      );
    }
    if (owner.state === "active" && owner.instanceId === context.localInstanceId && !expired) {
      const nextOwner = ownerValue(owner.instanceId, owner.epoch, context.now, "active");
      return output(
        "retain",
        nextOwner,
        [
          {
            type: "updateHeartbeat",
            ownerInstanceId: owner.instanceId,
            ownerEpoch: owner.epoch,
            heartbeatAt: context.now,
          },
        ],
        [{ type: "fenceRuntime", ownerEpoch: owner.epoch }],
        "owner",
        "pending",
        "pending-fence",
        context,
      );
    }
  }

  const epoch = (owner?.epoch ?? 0) + 1;
  const decision = owner === undefined || owner.state === "released" ? "acquire" : "takeover";
  return output(
    decision,
    ownerValue(context.localInstanceId, epoch, context.now, "active"),
    [
      {
        type: "upsertOwner",
        ownerInstanceId: context.localInstanceId,
        ownerEpoch: epoch,
        heartbeatAt: context.now,
        state: "active",
      },
    ],
    [{ type: "fenceRuntime", ownerEpoch: epoch }],
    "owner",
    "pending",
    "pending-fence",
    context,
  );
}

function tick(context: Context): JsonObject {
  requireOwnerMode(context);
  if (!currentOwnerMatches(context)) return staleOutput(context);
  const owner = requireStoredOwner(context);
  return output(
    "renew",
    ownerValue(owner.instanceId, owner.epoch, context.now, "active"),
    [
      {
        type: "updateHeartbeat",
        ownerInstanceId: owner.instanceId,
        ownerEpoch: owner.epoch,
        heartbeatAt: context.now,
      },
    ],
    [],
    "owner",
    context.localFence,
    context.localBarrier,
    context,
  );
}

function fenceResult(context: Context, result: string): JsonObject {
  requireOwnerMode(context);
  if (!["accepted", "stale", "unavailable"].includes(result))
    throw new Error("invalid-fence-result");
  if (result === "stale" || !currentOwnerMatches(context)) return staleOutput(context);
  const epoch = requireOwnerEpoch(context);
  if (result === "unavailable") {
    return output(
      "fence-unavailable",
      context.storedOwner ? ownerJson(context.storedOwner) : null,
      [],
      [{ type: "retryFence", ownerEpoch: epoch }],
      "owner",
      "unavailable",
      "pending-fence",
      context,
    );
  }

  const barrier = context.activeControl ? "handoff-required" : "complete";
  const effects = context.activeControl
    ? [handoffEffect("beginHandoff", context.activeControl, epoch)]
    : [];
  return output(
    "fence-accepted",
    context.storedOwner ? ownerJson(context.storedOwner) : null,
    [],
    effects,
    "owner",
    "accepted",
    barrier,
    context,
  );
}

function runtimeHandoff(context: Context, result: string): JsonObject {
  requireOwnerMode(context);
  if (!["complete", "unavailable", "stale"].includes(result)) {
    throw new Error("invalid-handoff-result");
  }
  if (context.localFence !== "accepted" || context.activeControl === undefined) {
    throw new Error("invalid-lifecycle");
  }
  if (result === "stale" || !currentOwnerMatches(context)) return staleOutput(context);
  const epoch = requireOwnerEpoch(context);
  if (result === "unavailable") {
    return output(
      "handoff-unavailable",
      context.storedOwner ? ownerJson(context.storedOwner) : null,
      [],
      [handoffEffect("retryHandoff", context.activeControl, epoch)],
      "owner",
      "accepted",
      "recovering",
      context,
    );
  }
  return output(
    "handoff-complete",
    context.storedOwner ? ownerJson(context.storedOwner) : null,
    [],
    [],
    "owner",
    "accepted",
    "complete",
    context,
  );
}

function handoff(context: Context): JsonObject {
  requireOwnerMode(context);
  if (!currentOwnerMatches(context)) return staleOutput(context);
  const owner = requireStoredOwner(context);
  return output(
    "handoff",
    ownerValue(owner.instanceId, owner.epoch, context.now, "handoff"),
    [
      {
        type: "markHandoff",
        ownerInstanceId: owner.instanceId,
        ownerEpoch: owner.epoch,
        heartbeatAt: context.now,
        state: "handoff",
      },
    ],
    [],
    "standby",
    context.localFence,
    "blocked",
    context,
  );
}

function stop(context: Context): JsonObject {
  if (context.localMode !== "owner" || !currentOwnerMatches(context)) {
    return output(
      "stop-local",
      context.storedOwner ? ownerJson(context.storedOwner) : null,
      [],
      [{ type: "stopLocal" }],
      "stopped",
      context.localFence,
      "blocked",
      context,
    );
  }
  const epoch = requireOwnerEpoch(context);
  if (context.activeControl) {
    return output(
      "stop-deferred",
      context.storedOwner ? ownerJson(context.storedOwner) : null,
      [],
      [
        {
          type: "cancelActiveBeforeRelease",
          executionId: context.activeControl.executionId,
          automationSessionId: context.activeControl.automationSessionId,
          ownerEpoch: epoch,
        },
      ],
      "stopped",
      context.localFence,
      "blocked",
      context,
    );
  }
  const owner = requireStoredOwner(context);
  return output(
    "release",
    ownerValue(owner.instanceId, owner.epoch, context.now, "released"),
    [
      {
        type: "markReleased",
        ownerInstanceId: owner.instanceId,
        ownerEpoch: owner.epoch,
        heartbeatAt: context.now,
        state: "released",
      },
    ],
    [{ type: "stopLocal" }],
    "stopped",
    context.localFence,
    "blocked",
    context,
  );
}

function staleOutput(context: Context): JsonObject {
  return output(
    "stale-owner",
    context.storedOwner ? ownerJson(context.storedOwner) : null,
    [],
    [{ type: "stopLocal" }],
    "stopped",
    "stale",
    "blocked",
    context,
  );
}

function output(
  decision: string,
  owner: JsonObject | null,
  ownerWrites: JsonObject[],
  effects: JsonObject[],
  mode: string,
  fence: string,
  barrier: string,
  context: Context,
): JsonObject {
  return {
    decision,
    owner,
    ownerWrites,
    effects,
    lifecycle: { mode, fence, barrier, scheduler: scheduler(mode, fence, barrier) },
    activeControl: context.activeControl ?? null,
  };
}

function scheduler(mode: string, fence: string, barrier: string): string {
  if (mode === "stopped") return "stopped";
  if (mode === "standby") return "standby";
  if (fence === "accepted" && barrier === "complete") return "enabled";
  return "barrier";
}

function handoffEffect(kind: string, control: JsonObject, ownerEpoch: number): JsonObject {
  return {
    type: kind,
    executionId: control.executionId,
    automationSessionId: control.automationSessionId,
    promptUserMessageId: control.promptUserMessageId,
    ownerEpoch,
  };
}

function currentOwnerMatches(context: Context): boolean {
  const owner = context.storedOwner;
  return (
    owner !== undefined &&
    owner.state === "active" &&
    owner.instanceId === context.localInstanceId &&
    owner.epoch === context.localOwnerEpoch
  );
}

function requireStoredOwner(context: Context): Owner {
  if (context.storedOwner === undefined) throw new Error("invalid-context");
  return context.storedOwner;
}

function requireOwnerEpoch(context: Context): number {
  if (context.localOwnerEpoch === undefined) throw new Error("invalid-context");
  return context.localOwnerEpoch;
}

function requireOwnerMode(context: Context): void {
  if (context.localMode !== "owner") throw new Error("invalid-lifecycle");
}

function isExpired(context: Context, owner: Owner): boolean {
  return context.nowMs - owner.heartbeatMs >= context.ttlMs;
}

function ownerJson(owner: Owner): JsonObject {
  return ownerValue(owner.instanceId, owner.epoch, owner.heartbeatAt, owner.state);
}

function ownerValue(
  instanceId: string,
  epoch: number,
  heartbeatAt: string,
  state: string,
): JsonObject {
  return { ownerInstanceId: instanceId, ownerEpoch: epoch, heartbeatAt, state };
}

function parseInstant(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return Number.NaN;
  }
  return Date.parse(value);
}

function asObject(value: unknown, error: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(error);
  return value as JsonObject;
}

function rejectUnknown(input: JsonObject, allowed: string[], error: string): void {
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error(error);
}

function rejectPresent(input: JsonObject, keys: string[]): void {
  if (keys.some((key) => key in input)) throw new Error("invalid-input");
}

function requiredString(input: JsonObject, key: string, error: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error(error);
  return value;
}

function positiveInteger(input: JsonObject, key: string, error: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new Error(error);
  return value;
}
