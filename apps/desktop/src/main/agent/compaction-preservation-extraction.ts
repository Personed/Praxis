import { getLatestHarnessTaskState, getSessionHarnessCompactionSignals } from "./agent-event-store";
import type { CompactionPreservationInput } from "./harness/compaction/compaction-preservation";
import { ToolResultStorage } from "./harness/tools/tool-result-storage";

/**
 * X1/HAR-01 extraction: build the structured preservation snapshot for one
 * session out of durable Modus stores. Everything is best-effort — a missing
 * or unreadable source simply drops its section, and the compaction handler
 * falls back to Pi's native summary when nothing can be extracted.
 *
 * Sources:
 * - objective/criteria/verification: latest persisted harness task state;
 * - decisions/errors: harness.decision / harness.failure agent events;
 * - spill ids: ToolResultStorage rows for the session, recoverable by id.
 */

function summarizeDecision(payload: Record<string, unknown>): string | undefined {
  const decision = payload.decision;
  const boundary = typeof payload.boundary === "string" ? payload.boundary : undefined;
  if (decision && typeof decision === "object") {
    const record = decision as Record<string, unknown>;
    const action =
      (typeof record.action === "string" && record.action) ||
      (typeof record.type === "string" && record.type) ||
      (typeof record.decision === "string" && record.decision) ||
      undefined;
    const rationale = typeof record.rationale === "string" ? record.rationale : undefined;
    const parts = [action, rationale, boundary ? `(${boundary})` : undefined].filter(Boolean);
    if (parts.length > 0) return parts.join(" — ");
  }
  return boundary ? `decisão em ${boundary}` : undefined;
}

function summarizeFailure(payload: Record<string, unknown>): string | undefined {
  const attempt = payload.attempt;
  if (!attempt || typeof attempt !== "object") return undefined;
  const record = attempt as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.strategyCode === "string") parts.push(`estratégia ${record.strategyCode}`);
  if (typeof record.hypothesisCode === "string") parts.push(`hipótese ${record.hypothesisCode}`);
  if (typeof record.reason === "string") parts.push(record.reason);
  if (typeof record.summary === "string") parts.push(record.summary);
  return parts.length > 0 ? parts.join(" — ") : undefined;
}

export function extractCompactionPreservation(input: {
  sessionId: string;
  runId: string;
  workspaceId?: string | undefined;
  objective?: string | undefined;
}): CompactionPreservationInput | undefined {
  const preservation: CompactionPreservationInput = {};

  try {
    const taskState = getLatestHarnessTaskState(input.sessionId, input.runId);
    if (taskState) {
      preservation.taskState = taskState;
    }
  } catch {
    // task state extraction is best-effort
  }

  if (input.objective) {
    preservation.objective = input.objective;
  }

  try {
    const signals = getSessionHarnessCompactionSignals(input.sessionId);
    const decisions: string[] = [];
    const failures: string[] = [];
    for (const signal of signals) {
      if (signal.type === "harness.decision") {
        const summary = summarizeDecision(signal.payload);
        if (summary) decisions.push(summary);
      } else {
        const summary = summarizeFailure(signal.payload);
        if (summary) failures.push(summary);
      }
    }
    if (decisions.length > 0) preservation.decisions = decisions;
    if (failures.length > 0) preservation.activeErrors = failures;
  } catch {
    // decision/failure extraction is best-effort
  }

  try {
    if (input.workspaceId) {
      const storage = ToolResultStorage.getInstance();
      const spills = storage.listSpills({
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
        runId: input.runId,
      });
      if (spills.length > 0) {
        preservation.spillIds = spills.map((spill) => spill.id);
      }
    }
  } catch {
    // spill listing is best-effort; retrieval stays available through the tool
  }

  const hasContent =
    preservation.taskState !== undefined ||
    preservation.objective !== undefined ||
    (preservation.decisions?.length ?? 0) > 0 ||
    (preservation.activeErrors?.length ?? 0) > 0 ||
    (preservation.evidence?.length ?? 0) > 0 ||
    (preservation.spillIds?.length ?? 0) > 0;
  return hasContent ? preservation : undefined;
}
