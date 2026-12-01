type JsonObject = Record<string, unknown>;

export const AUTOMATION_EVENT_CHANNEL = "automation:event";

/**
 * Pure shadow renderer-publication bridge. It plans exact `automation:event`
 * frames and refresh effects from conductor publication decisions without
 * emitting IPC, events, timers, or production side effects.
 */
export function translatePublicationBatch(context: unknown, input: unknown): JsonObject {
  const contextObject = asObject(context, "invalid-context");
  rejectUnknown(contextObject, ["selectedAutomationId", "windowOpen"]);
  if (typeof contextObject.windowOpen !== "boolean") throw new Error("invalid-context");
  const selectedValue = contextObject.selectedAutomationId;
  const selectedAutomationId =
    selectedValue === undefined || selectedValue === null
      ? undefined
      : typeof selectedValue === "string" && selectedValue.length > 0
        ? selectedValue
        : (() => {
            throw new Error("invalid-context");
          })();

  const inputObject = asObject(input, "invalid-input");
  rejectUnknown(inputObject, ["publications"]);
  if (!Array.isArray(inputObject.publications)) throw new Error("invalid-input");

  const ipcFrames: JsonObject[] = [];
  const deliveryOrder: JsonObject[] = [];
  const rendererEffects: JsonObject[] = [];
  inputObject.publications.forEach((entry, index) => {
    const publication = asObject(entry, "invalid-publication");
    rejectUnknown(publication, ["type", "execution"]);
    let payload: JsonObject;
    if (requiredString(publication, "type") === "publishExecution") {
      if (publication.execution === undefined) throw new Error("invalid-publication");
      validateExecution(publication.execution);
      payload = { type: "execution-changed", execution: publication.execution };
    } else if (requiredString(publication, "type") === "definitionsChanged") {
      payload = { type: "definitions-changed" };
    } else {
      throw new Error("invalid-publication");
    }

    deliveryOrder.push({ publication: index, target: "localListeners" });
    if (!contextObject.windowOpen) return;
    deliveryOrder.push({ publication: index, target: "rendererIpc" });
    ipcFrames.push({ channel: AUTOMATION_EVENT_CHANNEL, payload });
    const effects: JsonObject[] = [{ type: "refreshDefinitions" }];
    if (payload.type === "execution-changed" && selectedAutomationId !== undefined) {
      effects.push({ type: "refreshHistory", automationId: selectedAutomationId });
    }
    rendererEffects.push({ publication: index, effects });
  });

  return {
    ipcFrames,
    deliveryOrder,
    rendererEffects,
    deliveryPolicy: {
      localListeners: "first-isolated",
      rendererNotify: "after-local-best-effort",
      asyncRendererRefreshOverlap: true,
      historyGenerationGuard: true,
    },
  };
}

function validateExecution(value: unknown): void {
  const execution = asObject(value, "invalid-execution");
  rejectExecutionUnknown(execution, [
    "id",
    "automationId",
    "automationRevision",
    "triggerKey",
    "triggerKind",
    "scheduledFor",
    "config",
    "status",
    "sessionId",
    "runId",
    "createdAt",
    "startedAt",
    "completedAt",
    "error",
    "missedFirst",
    "missedLast",
    "missedCount",
  ]);
  for (const key of ["id", "automationId", "triggerKey", "createdAt"]) {
    if (requiredExecutionString(execution, key).length === 0) throw new Error("invalid-execution");
  }
  if (
    typeof execution.automationRevision !== "number" ||
    !Number.isInteger(execution.automationRevision) ||
    execution.automationRevision <= 0
  ) {
    throw new Error("invalid-execution");
  }
  if (
    !["scheduled", "manual", "missed_interval"].includes(
      requiredExecutionString(execution, "triggerKind"),
    )
  ) {
    throw new Error("invalid-execution");
  }
  for (const key of ["scheduledFor", "sessionId", "runId", "startedAt", "completedAt"]) {
    nullableString(execution, key);
  }
  if (
    ![
      "claimed",
      "running",
      "waiting_for_you",
      "cancelling",
      "cleanup_failed",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
      "skipped",
      "missed",
    ].includes(requiredExecutionString(execution, "status"))
  ) {
    throw new Error("invalid-execution");
  }
  if ("error" in execution && typeof execution.error !== "string")
    throw new Error("invalid-execution");
  if ("missedFirst" in execution && typeof execution.missedFirst !== "string") {
    throw new Error("invalid-execution");
  }
  if ("missedLast" in execution && typeof execution.missedLast !== "string") {
    throw new Error("invalid-execution");
  }
  if (
    "missedCount" in execution &&
    (typeof execution.missedCount !== "number" ||
      !Number.isInteger(execution.missedCount) ||
      execution.missedCount < 0)
  ) {
    throw new Error("invalid-execution");
  }
  validateConfig(execution.config);
}

function validateConfig(value: unknown): void {
  const config = asObject(value, "invalid-execution");
  rejectExecutionUnknown(config, [
    "name",
    "instruction",
    "schedule",
    "timeZone",
    "workspaceId",
    "cwd",
    "agentId",
    "providerId",
    "modelId",
    "thinkingLevel",
    "thinkingVariant",
  ]);
  for (const key of [
    "name",
    "instruction",
    "timeZone",
    "workspaceId",
    "cwd",
    "providerId",
    "modelId",
  ]) {
    requiredExecutionString(config, key);
  }
  nullableString(config, "agentId");
  if (
    !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
      requiredExecutionString(config, "thinkingLevel"),
    )
  ) {
    throw new Error("invalid-execution");
  }
  if ("thinkingVariant" in config && typeof config.thinkingVariant !== "string") {
    throw new Error("invalid-execution");
  }
  validateSchedule(config.schedule);
}

function validateSchedule(value: unknown): void {
  const schedule = asObject(value, "invalid-execution");
  const kind = requiredExecutionString(schedule, "kind");
  if (kind === "once") {
    rejectExecutionUnknown(schedule, ["kind", "at"]);
    requiredExecutionString(schedule, "at");
    return;
  }
  if (kind === "daily") {
    rejectExecutionUnknown(schedule, ["kind", "localTime"]);
    requiredExecutionString(schedule, "localTime");
    return;
  }
  if (kind !== "weekly") throw new Error("invalid-execution");
  rejectExecutionUnknown(schedule, ["kind", "daysOfWeek", "localTime"]);
  requiredExecutionString(schedule, "localTime");
  if (
    !Array.isArray(schedule.daysOfWeek) ||
    schedule.daysOfWeek.length === 0 ||
    schedule.daysOfWeek.length > 7 ||
    !schedule.daysOfWeek.every(
      (day) => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6,
    )
  ) {
    throw new Error("invalid-execution");
  }
}

function nullableString(input: JsonObject, key: string): void {
  if (!(input[key] === null || typeof input[key] === "string"))
    throw new Error("invalid-execution");
}

function requiredString(input: JsonObject, key: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error("invalid-input");
  return value;
}

function requiredExecutionString(input: JsonObject, key: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error("invalid-execution");
  return value;
}

function asObject(value: unknown, error: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(error);
  return value as JsonObject;
}

function rejectUnknown(input: JsonObject, allowed: string[]): void {
  if (!Object.keys(input).every((key) => allowed.includes(key))) throw new Error("invalid-input");
}

function rejectExecutionUnknown(input: JsonObject, allowed: string[]): void {
  if (!Object.keys(input).every((key) => allowed.includes(key)))
    throw new Error("invalid-execution");
}
