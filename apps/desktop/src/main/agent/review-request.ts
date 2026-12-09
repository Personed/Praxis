import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { AgentEvent } from "../../shared/contracts";
import { getDatabase } from "../db/database";
import { recordAgentEvent } from "./agent-event-store";

export type WorkspaceReviewRequest = {
  requestId: string;
  eventCursor: number;
  event: Extract<AgentEvent, { type: "review.requested" }>;
};

/**
 * Records the user-visible workspace review action as the factual origin that a
 * later review admission can reference. This is an explicit user action event,
 * not a fabricated conversational user message or model run.
 */
export function recordWorkspaceReviewRequest(
  input: {
    sessionId: string;
    workspaceId: string;
    cwd: string;
    mode: string;
    objective: string;
    requestId?: string;
  },
  options: { database?: DatabaseSync; idempotencyKey?: string } = {},
): WorkspaceReviewRequest {
  for (const value of [
    input.sessionId,
    input.workspaceId,
    input.cwd,
    input.mode,
    input.objective,
  ]) {
    if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
      throw new Error("Workspace review request requires factual non-empty identity fields");
    }
  }
  const event: WorkspaceReviewRequest["event"] = {
    type: "review.requested",
    sessionId: input.sessionId,
    requestId:
      input.requestId ??
      (options.idempotencyKey
        ? createHash("sha256").update(options.idempotencyKey).digest("hex")
        : randomUUID()),
    workspaceId: input.workspaceId,
    cwd: resolve(input.cwd),
    mode: input.mode,
    objective: input.objective,
  };
  const eventCursor = recordAgentEvent(event, {
    ...(options.database ? { database: options.database } : {}),
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
  });
  const persisted = getWorkspaceReviewRequestEvent(
    eventCursor,
    input.sessionId,
    options.database ?? getDatabase(),
  );
  return {
    requestId: persisted?.requestId ?? event.requestId,
    eventCursor,
    event: persisted ?? event,
  };
}

export function getWorkspaceReviewRequestEvent(
  eventCursor: number,
  sessionId: string,
  db: DatabaseSync = getDatabase(),
): WorkspaceReviewRequest["event"] | undefined {
  if (!Number.isSafeInteger(eventCursor) || eventCursor < 1) return undefined;
  const row = db
    .prepare(
      "select payload_json as payloadJson from agent_events where rowid = ? and session_id = ? and type = 'review.requested'",
    )
    .get(eventCursor, sessionId) as { payloadJson: string } | undefined;
  if (!row) return undefined;
  try {
    const event = JSON.parse(row.payloadJson) as WorkspaceReviewRequest["event"];
    return event.type === "review.requested" && event.sessionId === sessionId ? event : undefined;
  } catch {
    return undefined;
  }
}
