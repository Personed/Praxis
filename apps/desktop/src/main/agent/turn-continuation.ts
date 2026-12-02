/** Pure post-prompt continuation gates shared with the Rust runtime foundation. */

/** Bound preventing compact→continue loops after PI threshold compaction. */
export const MAX_THRESHOLD_CONTINUES = 2;

/** Whether a threshold compaction may immediately re-prompt inside the same run. */
export function shouldContinueAfterThresholdCompaction(input: {
  stillRunning: boolean;
  cwdMoved: boolean;
  compact?:
    | {
        reason?: string | undefined;
        willRetry?: boolean | undefined;
        aborted?: boolean | undefined;
      }
    | undefined;
  thresholdContinues: number;
}): boolean {
  return (
    input.stillRunning &&
    !input.cwdMoved &&
    Boolean(input.compact) &&
    input.compact?.reason === "threshold" &&
    !input.compact.willRetry &&
    !input.compact.aborted &&
    input.thresholdContinues < MAX_THRESHOLD_CONTINUES
  );
}

/** Whether a settled visible-output turn may enter the first QA/todo continuation evaluation. */
export function shouldAdmitPostPromptContinuation(input: {
  settledStatus: string | undefined;
  hasVisibleOutput: boolean;
  turnError: string | undefined;
  cancelling: boolean;
  continuationStarted: boolean;
  cwdMoved: boolean;
}): boolean {
  return (
    input.settledStatus === "running" &&
    input.hasVisibleOutput &&
    !input.turnError &&
    !input.cancelling &&
    !input.continuationStarted &&
    !input.cwdMoved
  );
}

export type FirstQaTodoContinuationAdmission =
  | {
      qaNeedsContinuation: boolean;
      startContinuation: true;
      reasonCode: "actionable_todos" | "failed_qa" | "missing_qa";
    }
  | {
      qaNeedsContinuation: boolean;
      startContinuation: false;
      reasonCode?: undefined;
    };

/** Composes the first bounded QA/todo continuation decision from already-read host facts. */
export function firstQaTodoContinuationAdmission(input: {
  todoDecisionAction: string;
  hasQueuedInput: boolean;
  continuationAttempt: number;
  eligibleScriptCount: number;
  qaRequired: boolean;
  qaStatus: string;
  adaptiveAction?: string | undefined;
}): FirstQaTodoContinuationAdmission {
  const todoNeedsContinuation = input.todoDecisionAction === "continue";
  const qaNeedsContinuation =
    input.todoDecisionAction !== "blocked" &&
    !input.hasQueuedInput &&
    input.continuationAttempt < 1 &&
    input.eligibleScriptCount > 0 &&
    input.qaRequired &&
    (input.qaStatus === "missing" ||
      input.qaStatus === "unavailable" ||
      input.qaStatus === "failed");
  const avoidRetry = input.adaptiveAction === "avoid_retry";
  const startContinuation =
    (todoNeedsContinuation || qaNeedsContinuation) && (!avoidRetry || input.qaStatus === "failed");
  if (startContinuation) {
    return {
      qaNeedsContinuation,
      startContinuation,
      reasonCode: todoNeedsContinuation
        ? "actionable_todos"
        : input.qaStatus === "failed"
          ? "failed_qa"
          : "missing_qa",
    };
  }
  return { qaNeedsContinuation, startContinuation };
}
