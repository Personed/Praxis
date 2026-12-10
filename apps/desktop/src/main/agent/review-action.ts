import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { BrowserWindow as BrowserWindowType } from "electron";
import type { AgentReviewAdmission } from "../../shared/contracts";
import { getAgent } from "../agents/agents-store";
import { getAgentSession } from "./agent-store";
import { startReviewerExecution } from "./review-execution-service";
import { recordWorkspaceReviewRequest, type WorkspaceReviewRequest } from "./review-request";
import { WORKSPACE_REVIEW_OBJECTIVE } from "./review-workspace-objective";
import type { AgentRuntime } from "./runtime";
import { resolveAvailableSubagent } from "./subagents-config";
import {
  resolveAgentTurnModel,
  resolveExplicitTurnModel,
  resolveTurnModel,
  type TurnModelDeps,
} from "./user-turn-model";

export { WORKSPACE_REVIEW_OBJECTIVE } from "./review-workspace-objective";

export const WORKSPACE_REVIEW_MODE = "review";

/**
 * Productive workspace review admission. The IPC call returns after the factual
 * request is admitted and the reviewer child is dispatched; terminal user-facing
 * state is the asynchronously published `review.result` event.
 */
export async function startWorkspaceReviewAction(input: {
  window: BrowserWindowType;
  runtime: Pick<AgentRuntime, "ensure" | "runSubagent">;
  sessionId: string;
  cwd: string;
  workspaceId?: string | undefined;
  turnModelDeps: TurnModelDeps;
  onRequest?: (request: WorkspaceReviewRequest) => void;
  artifactRoot?: string;
  db?: DatabaseSync;
}): Promise<AgentReviewAdmission> {
  const session = getAgentSession(input.sessionId);
  if (!session) {
    throw new Error(`Unknown agent session: ${input.sessionId}`);
  }
  if (input.workspaceId !== undefined && input.workspaceId !== session.workspaceId) {
    throw new Error("Review workspace does not belong to the selected session");
  }
  const workspaceRoot = resolve(input.cwd);
  const reviewer = resolveAvailableSubagent(workspaceRoot, "reviewer");
  if (!reviewer) {
    throw new Error("The reviewer subagent profile is unavailable");
  }

  const agentModelId = session.agentId ? getAgent(session.agentId)?.modelId : undefined;
  let inheritedModelId = resolveAgentTurnModel(
    agentModelId,
    session.model,
    session.agentId !== undefined,
    input.turnModelDeps,
  );
  if (inheritedModelId === undefined) {
    const restored = await input.runtime.ensure(input.window, session.id);
    inheritedModelId = resolveExplicitTurnModel(restored.model, input.turnModelDeps);
  }
  const inheritedOrDefaultModelId = inheritedModelId ?? resolveTurnModel(null, input.turnModelDeps);
  const childModelId = reviewer.model !== "inherit" ? reviewer.model : inheritedOrDefaultModelId;

  const request = recordWorkspaceReviewRequest(
    {
      sessionId: session.id,
      workspaceId: session.workspaceId,
      cwd: workspaceRoot,
      mode: WORKSPACE_REVIEW_MODE,
      objective: WORKSPACE_REVIEW_OBJECTIVE,
    },
    { ...(input.db ? { database: input.db } : {}) },
  );
  input.onRequest?.(request);

  const started = await startReviewerExecution({
    window: input.window,
    runtime: input.runtime,
    parentSessionId: session.id,
    workspaceId: session.workspaceId,
    workspaceRoot,
    mode: WORKSPACE_REVIEW_MODE,
    objective: WORKSPACE_REVIEW_OBJECTIVE,
    task: "Review workspace changes",
    childModelId,
    reviewer,
    origin: { kind: "workspace_review_action", requestEventCursor: request.eventCursor },
    ...(input.artifactRoot ? { artifactRoot: input.artifactRoot } : {}),
    ...(input.db ? { db: input.db } : {}),
  });

  return {
    reviewId: started.reviewRunId,
    sessionId: session.id,
    workspaceId: session.workspaceId,
    cwd: workspaceRoot,
    childSessionId: started.session.id,
    contextSnapshotId: started.contextSnapshotId,
    status: "admitted",
  };
}
