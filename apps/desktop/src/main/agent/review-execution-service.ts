import type { DatabaseSync } from "node:sqlite";
import type { BrowserWindow as BrowserWindowType } from "electron";
import {
  defaultReviewContextArtifactRoot,
  prepareReviewContextInvocation,
} from "./review-context-invocation";
import type { AgentRuntime } from "./runtime";
import type { AvailableSubagentProfile } from "./subagents-config";

export type ReviewExecutionOrigin =
  | {
      kind: "agent_tool_invocation";
      agentRunId: string;
      messageId: string | null | undefined;
    }
  | {
      kind: "workspace_review_action";
      requestEventCursor: number;
    };

export type ReviewerExecutionStart = {
  session: Awaited<ReturnType<AgentRuntime["runSubagent"]>>["session"];
  reviewRunId: string;
  contextSnapshotId: string;
};

/** Shared productive REV admission+dispatch path used by agent-tool and workspace-action origins. */
export async function startReviewerExecution(input: {
  window: BrowserWindowType;
  runtime: Pick<AgentRuntime, "runSubagent">;
  parentSessionId: string;
  workspaceId: string;
  workspaceRoot: string;
  mode: string;
  objective: string;
  task: string;
  childModelId: string;
  reviewer: AvailableSubagentProfile;
  origin: ReviewExecutionOrigin;
  artifactRoot?: string;
  db?: DatabaseSync;
}): Promise<ReviewerExecutionStart> {
  const origin =
    input.origin.kind === "agent_tool_invocation"
      ? {
          originKind: "agent_tool_invocation" as const,
          originAgentRunId: input.origin.agentRunId,
          originMessageId: input.origin.messageId ?? null,
          originRequestEventCursor: null,
        }
      : {
          originKind: "workspace_review_action" as const,
          originAgentRunId: null,
          originMessageId: null,
          originRequestEventCursor: input.origin.requestEventCursor,
        };
  const invocation = await prepareReviewContextInvocation({
    artifactRoot: input.artifactRoot ?? defaultReviewContextArtifactRoot(),
    workspaceRoot: input.workspaceRoot,
    workspaceId: input.workspaceId,
    originSessionId: input.parentSessionId,
    ...origin,
    mode: input.mode,
    objective: input.objective,
    childModelId: input.childModelId,
    reviewerPolicy: {
      name: input.reviewer.name,
      readOnly: input.reviewer.readOnly,
      ...(input.reviewer.tools ? { tools: input.reviewer.tools } : {}),
      ...(input.reviewer.disallowedTools
        ? { disallowedTools: input.reviewer.disallowedTools }
        : {}),
      isolation: input.reviewer.isolation,
    },
    ...(input.db ? { db: input.db } : {}),
  });
  try {
    const started = await input.runtime.runSubagent(input.window, {
      parentSessionId: input.parentSessionId,
      task: input.task,
      prompt: input.objective,
      subagentType: input.reviewer.name,
      subagent: {
        name: input.reviewer.name,
        body: input.reviewer.body,
        model: input.childModelId,
        readOnly: input.reviewer.readOnly,
        ...(input.reviewer.tools ? { tools: input.reviewer.tools } : {}),
        ...(input.reviewer.disallowedTools
          ? { disallowedTools: input.reviewer.disallowedTools }
          : {}),
        isolation: input.reviewer.isolation,
      },
      reviewContextBundle: invocation.reference,
    });
    return {
      session: started.session,
      reviewRunId: invocation.runId,
      contextSnapshotId: invocation.reference.contextSnapshotId,
    };
  } catch (error) {
    try {
      invocation.markPreparationFailed();
    } catch {
      // Preserve the dispatch rejection as the execution failure.
    }
    throw error;
  }
}
