import type {
  HarnessDeliveryAssessment,
  HarnessQAResult,
  HarnessTaskCheckKind,
} from "../../shared/contracts";
import { getDatabase } from "../db/database";
import {
  getRunSourceWritePaths,
  getRunToolEvidence,
  getRunWorkspaceRevision,
} from "./agent-event-store";
import { updateAgentRunStatus } from "./agent-run-store";
import { commitGoalCompletion, type GoalCompletion } from "./goal-state";
import { recognizeCheckInvocation } from "./harness/qa-evidence";
import { coversChangedPaths } from "./harness/qa-scope";
import { requestedCheckKinds } from "./harness/required-checks";
import { checkCommand } from "./runtime-qa-helper";

/** One possible verification of a specific, already attempted npm check. No shell output. */
export type GoalRecheck = {
  goalCreatedAt: string;
  command: string;
  config: string;
  check: HarnessTaskCheckKind;
  revision: string;
  restoreRowId?: number;
};

export function failedGoalCheck(input: {
  sessionId: string;
  runId: string;
  cwd: string;
  goalCreatedAt: string;
  qa: HarnessQAResult;
  eligibleScripts: string[];
  requiredChecks: HarnessTaskCheckKind[];
  restoreRowId?: number | undefined;
}): GoalRecheck | undefined {
  if (!input.qa.required || input.qa.status !== "failed") return undefined;
  const failed = input.qa.evidence.filter((item) => item.status === "failed");
  const check = failed[0]?.checkName;
  if (failed.length !== 1 || !check || !input.requiredChecks.includes(check) || !failed[0]?.eventId)
    return undefined;
  const event = getRunToolEvidence(input.sessionId, input.runId, input.restoreRowId).find(
    (e) => e.eventId === failed[0]?.eventId,
  );
  if (
    event?.type !== "tool.ended" ||
    event.toolName !== "terminal_run" ||
    event.checkName !== check ||
    !event.packageConfigDigest ||
    !event.workspaceRevision ||
    !event.sourceStable ||
    !event.checkConfigStable ||
    event.aborted ||
    event.skipped ||
    event.timedOut ||
    !event.exitCode
  )
    return undefined;
  for (const label of input.eligibleScripts) {
    const command = checkCommand(label);
    const invocation = recognizeCheckInvocation("terminal_run", command, input.cwd);
    if (
      invocation?.packageConfigDigest === event.packageConfigDigest &&
      invocation.checkName === check &&
      !invocation.mutatesSource &&
      !invocation.allowsNoTests
    ) {
      return {
        goalCreatedAt: input.goalCreatedAt,
        command,
        check,
        config: event.packageConfigDigest,
        revision: event.workspaceRevision,
        ...(input.restoreRowId !== undefined ? { restoreRowId: input.restoreRowId } : {}),
      };
    }
  }
  return undefined;
}

export function repairedGoalCheck(
  candidate: GoalRecheck,
  input: {
    sessionId: string;
    runId: string;
    cwd: string;
    marker: number;
    qa: HarnessQAResult;
    changedPaths: string[];
    requiredChecks: HarnessTaskCheckKind[];
    restoreRowId?: number | undefined;
  },
): GoalRecheck | undefined {
  if (
    input.restoreRowId !== candidate.restoreRowId ||
    !input.qa.required ||
    input.qa.status !== "missing" ||
    !input.requiredChecks.includes(candidate.check) ||
    !input.qa.evidence.some(
      (item) => item.checkName === candidate.check && item.status === "missing",
    ) ||
    input.qa.evidence.some((item) => item.status !== "missing" && item.status !== "passed")
  )
    return undefined;
  const written = getRunSourceWritePaths(input.sessionId, input.runId, input.marker);
  if (!input.changedPaths.some((path) => written.includes(path))) return undefined;
  const invocation = recognizeCheckInvocation("terminal_run", candidate.command, input.cwd);
  if (
    invocation?.packageConfigDigest !== candidate.config ||
    !coversChangedPaths(invocation.paths, input.changedPaths, invocation.fullProject)
  )
    return undefined;
  const revision = getRunWorkspaceRevision(input.sessionId, input.runId);
  return revision && revision !== candidate.revision ? { ...candidate, revision } : undefined;
}

/** A recheck narrows the normal tool set. It never grants permissions or launches a process. */
export function allowGoalRecheckCall(
  candidate: GoalRecheck,
  cwd: string,
  toolName: string,
  args: unknown,
): boolean {
  if (toolName === "get_goal" || toolName === "complete_goal") return true;
  if (toolName !== "terminal_run" || !args || typeof args !== "object" || Array.isArray(args))
    return false;
  const payload = args as Record<string, unknown>;
  if (Object.keys(payload).length !== 1 || payload.command !== candidate.command) return false;
  const invocation = recognizeCheckInvocation("terminal_run", candidate.command, cwd);
  return (
    invocation?.packageConfigDigest === candidate.config && invocation.checkName === candidate.check
  );
}

/**
 * Recognize explicit check obligations at settlement. Goal text cannot initiate a
 * command or override the user's instructions, even if it names an npm script.
 */
export function goalCheckKinds(criteria: readonly string[]): Set<HarnessTaskCheckKind> {
  const kinds = new Set<HarnessTaskCheckKind>();
  for (const criterion of criteria) {
    const text = criterion.normalize("NFKC").trim();
    for (const kind of requestedCheckKinds(text)) kinds.add(kind);
    const result =
      /^(?:(?:all|todos os|os)\s+)?(tests?|testes?|typecheck|lint|build)\s+(?:pass(?:es|ed)?|green|succeeds?|successful|passa(?:m|ram)?|aprovad[oa]s?|verde[s]?|sem erros)\b/i.exec(
        text,
      );
    const script =
      /^`?npm (?:run )?(test|typecheck|lint|build)`?(?:$|\s+(?:exits? 0|pass(?:es|ed)?|com sucesso|sem erros)\b)/i.exec(
        text,
      );
    const target = result?.[1] ?? script?.[1];
    if (target) for (const kind of requestedCheckKinds(`run ${target}`)) kinds.add(kind);
  }
  return kinds;
}

function canCommitGoal(input: {
  sessionId: string;
  runId: string;
  delivery: HarnessDeliveryAssessment;
  qa: HarnessQAResult | undefined;
  proposal: GoalCompletion;
}): boolean {
  const { delivery, qa, proposal } = input;
  if (
    !qa ||
    (qa.required ? qa.status !== "passed" : qa.status !== "not_required" && qa.status !== "passed")
  )
    return false;
  if (
    delivery.status !== "accepted" &&
    !(
      delivery.status === "unverified" &&
      delivery.reasonCodes.length === 1 &&
      delivery.reasonCodes[0] === "no_tracked_requirements"
    )
  )
    return false;
  const passed = qa.evidence.filter(
    (item) =>
      item.kind === "check" &&
      item.status === "passed" &&
      item.eventId &&
      item.runId === input.runId,
  );
  if (qa.required && !passed.length) return false;
  for (const kind of goalCheckKinds(proposal.goal.doneWhen)) {
    if (!passed.some((item) => item.checkName === kind)) return false;
  }
  if (passed.length) {
    const revision = getRunWorkspaceRevision(input.sessionId, input.runId);
    if (!revision || passed.some((item) => item.revision !== revision)) return false;
  }
  return true;
}

/** No evidence is written if cancellation, a stale check or an open task wins. */
export function settleGoalRun(input: {
  sessionId: string;
  runId: string;
  delivery: HarnessDeliveryAssessment;
  qa: HarnessQAResult | undefined;
  proposal: GoalCompletion;
  stopped: boolean;
}): HarnessDeliveryAssessment {
  if (input.stopped || !canCommitGoal(input)) {
    updateAgentRunStatus(input.runId, "completed");
    return {
      status: input.delivery.status === "accepted" ? "unverified" : input.delivery.status,
      reasonCodes: [...input.delivery.reasonCodes, "goal_evidence_pending"],
    };
  }
  const db = getDatabase();
  db.exec("savepoint goal_completion");
  try {
    commitGoalCompletion(input.sessionId, input.proposal);
    updateAgentRunStatus(input.runId, "completed");
    db.exec("release savepoint goal_completion");
  } catch (error) {
    db.exec("rollback to savepoint goal_completion");
    db.exec("release savepoint goal_completion");
    throw error;
  }
  return input.delivery;
}
