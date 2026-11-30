import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  normalizeSubagentWorktreePath,
  shouldShowSubagentWorktreeReviewCard,
  subagentComposerReplacement,
  subagentConflictChoiceAfterApply,
  subagentConflictChoiceModel,
  subagentWorktreeActionTargets,
  subagentWorktreeApplyBlockedReason,
  subagentWorktreeReviewCardModel,
  subagentWorktreeWatchPlan,
} from "./subagentWorktreeReview";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/subagent-worktree-review.cases.json"),
    "utf8",
  ),
) as Fixture;

const opt = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

function run(operation: string, input: Record<string, never>): unknown {
  switch (operation) {
    case "show":
      return shouldShowSubagentWorktreeReviewCard(opt(input.worktree));
    case "applyBlockedReason":
      return subagentWorktreeApplyBlockedReason(opt(input.status));
    case "reviewCard":
      return subagentWorktreeReviewCardModel({
        worktree: input.worktree,
        applyBlockedReason: opt(input.applyBlockedReason),
        busy: opt(input.busy),
        mergeInProgress: input.mergeInProgress,
        stats: opt(input.stats),
      });
    case "conflictChoice":
      return subagentConflictChoiceModel({ worktree: input.worktree, busy: opt(input.busy) });
    case "composerReplacement":
      return subagentComposerReplacement({
        sessionId: input.sessionId,
        worktree: opt(input.worktree),
        conflictChoiceSessionId: opt(input.conflictChoiceSessionId),
      });
    case "conflictChoiceAfterApply":
      return subagentConflictChoiceAfterApply(input.sessionId, input.updated);
    case "normalizePath":
      return normalizeSubagentWorktreePath(opt(input.path));
    case "watchPlan":
      return subagentWorktreeWatchPlan(input.sessions);
    case "actionTargets":
      return subagentWorktreeActionTargets(input.session, opt(input.parentCwd));
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

describe("subagent worktree review shared contract", () => {
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(run(testCase.operation, testCase.input) ?? null).toEqual(testCase.expected);
    });
  }
});
