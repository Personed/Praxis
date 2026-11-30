/** Pure stream/event projections shared with the Rust runtime foundation. */

import type { AgentEvent, AgentSessionInfo, ContextUsageInfo } from "../../shared/contracts";

export type TurnImagesInput = {
  attachments?: ReadonlyArray<{ data: string; mimeType: string }> | undefined;
};

/** Maps prompt image attachments to pi's image content shape. */
export function buildTurnImages(
  input: TurnImagesInput,
): Array<{ type: "image"; data: string; mimeType: string }> {
  return (input.attachments ?? []).map((attachment) => ({
    type: "image" as const,
    data: attachment.data,
    mimeType: attachment.mimeType,
  }));
}

type AssistantTurnMessage = {
  role?: unknown;
  stopReason?: unknown;
  errorMessage?: unknown;
};

/**
 * The authoritative end-of-turn error from pi's message log: the last assistant
 * message's stopReason/errorMessage, with the runtime's fallback text.
 */
export function lastAssistantTurnError(session: {
  state: { messages: unknown };
}): string | undefined {
  const messages = session.state.messages as ReadonlyArray<AssistantTurnMessage>;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") {
      continue;
    }
    if (message.stopReason !== "error") {
      return undefined;
    }
    return typeof message.errorMessage === "string" && message.errorMessage.trim()
      ? message.errorMessage
      : "The model returned an error without additional details.";
  }
  return undefined;
}

export type ContextUsageSnapshot = {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
};

export function createContextUsageEvent(
  sessionId: string,
  session: { getContextUsage(): ContextUsageSnapshot | null | undefined },
): Extract<AgentEvent, { type: "context.updated" }> | undefined {
  const usage = session.getContextUsage();
  if (!usage) {
    return undefined;
  }
  return {
    type: "context.updated",
    sessionId,
    usage: toContextUsageInfo(usage),
  };
}

export function toContextUsageInfo(usage: ContextUsageSnapshot): ContextUsageInfo {
  return {
    tokens: usage.tokens,
    contextWindow: usage.contextWindow,
    percent: usage.percent,
  };
}

export function shouldPublishContextUsage(event: { type?: unknown }): boolean {
  return (
    event.type === "agent_end" ||
    event.type === "message_end" ||
    event.type === "tool_execution_end" ||
    event.type === "compaction_end"
  );
}

export function subagentUpdateFromChildEvent(
  parentSessionId: string,
  event: AgentEvent,
): Extract<AgentEvent, { type: "subagent.updated" }> | undefined {
  const base = {
    type: "subagent.updated" as const,
    sessionId: parentSessionId,
    childSessionId: event.sessionId,
  };
  switch (event.type) {
    case "run.started":
      return { ...base, status: "running" };
    case "run.completed":
      return { ...base, status: "completed" };
    case "run.failed":
      return { ...base, status: "failed" };
    case "run.blocked":
      return { ...base, status: "blocked" };
    case "run.cancelled":
      return { ...base, status: "cancelled" };
    case "tool.started":
    case "tool.delta":
      return { ...base, status: "running", activity: { kind: "tool", name: event.toolName } };
    case "thinking.delta":
      return { ...base, status: "running", activity: { kind: "thinking" } };
    case "message.delta":
      return { ...base, status: "running", activity: { kind: "writing" } };
    default:
      return undefined;
  }
}

export function shouldPersistSubagentUpdate(event: AgentEvent): boolean {
  return (
    event.type === "run.started" ||
    event.type === "run.completed" ||
    event.type === "run.failed" ||
    event.type === "run.blocked" ||
    event.type === "run.cancelled" ||
    event.type === "tool.started"
  );
}

export function isSubagentBusy(status: AgentSessionInfo["status"]): boolean {
  return status === "starting" || status === "running" || status === "blocked";
}

/** Escapes text placed inside a model-facing XML-ish context tag. */
export function escapeContextText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
