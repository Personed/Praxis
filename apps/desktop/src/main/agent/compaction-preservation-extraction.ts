import {
  getAgentRunPrompt,
  getLatestHarnessTaskState,
  getLatestSessionPlan,
  getSessionHarnessCompactionSignals,
} from "./agent-event-store";
import type { CompactionPreservationInput } from "./harness/compaction/compaction-preservation";
import { isFeatureFlagEnabled } from "./harness/feature-flags";
import { taskPlanFingerprint } from "./harness/task-state";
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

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
  const rawAttempt = payload.attempt;
  const attempt = isRecord(rawAttempt) ? rawAttempt : undefined;
  if (!attempt) return undefined;
  const parts = [
    typeof attempt.strategyCode === "string" ? `estratégia ${attempt.strategyCode}` : undefined,
    typeof attempt.hypothesisCode === "string" ? `hipótese ${attempt.hypothesisCode}` : undefined,
    typeof attempt.reasonCode === "string" ? `motivo ${attempt.reasonCode}` : undefined,
    typeof attempt.revision === "string" ? `rev ${attempt.revision}` : undefined,
  ].filter((part): part is string => typeof part === "string" && part.length > 0);
  const reason =
    typeof attempt.reason === "string" && attempt.reason.length > 0 ? attempt.reason : undefined;
  const evidenceIds = Array.isArray(attempt.evidenceEventIds)
    ? attempt.evidenceEventIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  const evidenceSuffix = evidenceIds.length > 0 ? `; evidências: ${evidenceIds.join(", ")}` : "";
  if (parts.length > 0) {
    return `${parts.join(" ")}${reason ? ` — ${reason}` : ""}${evidenceSuffix}`;
  }
  if (reason) return `${reason}${evidenceSuffix}`;
  if (typeof payload.summary === "string" && payload.summary.length > 0) {
    return `${payload.summary}${evidenceSuffix}`;
  }
  return undefined;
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
      // Resolve durable acceptance-criteria descriptions for opaque positional
      // plan-criterion ids. The plan is only trusted when its recomputed
      // fingerprint matches the one captured in the task state. Without a
      // fingerprint there is no verifiable provenance, so nothing resolves.
      const hasOpaque = taskState.criteria.some((criterion) =>
        criterion.criterionId.startsWith("opaque:plan-criterion:"),
      );
      if (hasOpaque && taskState.planId) {
        try {
          const plan = getLatestSessionPlan(input.sessionId);
          if (plan && typeof plan.id === "string" && plan.id === taskState.planId) {
            const fingerprint = taskPlanFingerprint(plan as never);
            if (taskState.planFingerprint && fingerprint === taskState.planFingerprint) {
              const spec = plan.spec as
                | { acceptanceCriteria?: Array<{ description?: unknown }> }
                | undefined;
              const acceptance = spec?.acceptanceCriteria ?? [];
              const descriptions: Record<string, string> = {};
              for (const criterion of taskState.criteria) {
                const match = /^opaque:plan-criterion:(\d+)$/.exec(criterion.criterionId);
                if (!match) continue;
                const index = Number.parseInt(match[1] ?? "", 10);
                const description = acceptance[index]?.description;
                if (typeof description === "string" && description.length > 0) {
                  descriptions[criterion.criterionId] = description;
                }
              }
              if (Object.keys(descriptions).length > 0) {
                preservation.criterionDescriptions = descriptions;
              }
            }
          }
        } catch {
          // description resolution is best-effort; ids alone are still rendered
        }
      }
    }
  } catch {
    // task state extraction is best-effort
  }

  const resolvedObjective =
    input.objective && input.objective.trim().length > 0
      ? input.objective.trim()
      : getAgentRunPrompt(input.runId);
  if (resolvedObjective) {
    preservation.objective = resolvedObjective;
  }

  try {
    const signals = getSessionHarnessCompactionSignals(input.sessionId, 20, input.runId);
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
    const evidenceLines = new Set<string>();
    for (const signal of signals) {
      if (signal.type !== "harness.failure") continue;
      const attempt = signal.payload.attempt;
      if (!attempt || typeof attempt !== "object") continue;
      const ids = (attempt as Record<string, unknown>).evidenceEventIds;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id === "string" && id.length > 0) {
          evidenceLines.add(`evento de evidência ${id}`);
        }
      }
    }
    if (evidenceLines.size > 0) preservation.evidence = [...evidenceLines];
  } catch {
    // decision/failure extraction is best-effort
  }

  // Only advertise spill references as recoverable when the retrieval tool
  // path is actually active for this session; otherwise the ids would point
  // at storage the agent cannot reach.
  const spillRetrievalActive = isFeatureFlagEnabled("MODUS_TOOL_RESULT_SPILL");
  try {
    if (input.workspaceId && spillRetrievalActive) {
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
