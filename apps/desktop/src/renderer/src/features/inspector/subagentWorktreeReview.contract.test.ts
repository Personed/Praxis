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

type ReviewCardInput = Parameters<typeof subagentWorktreeReviewCardModel>[0];
type ConflictChoiceInput = Parameters<typeof subagentConflictChoiceModel>[0];
type ComposerReplacementInput = Parameters<typeof subagentComposerReplacement>[0];
type ActionTargetsSession = Parameters<typeof subagentWorktreeActionTargets>[0];
type WatchPlanSessions = Parameters<typeof subagentWorktreeWatchPlan>[0];
type ConflictChoiceAfterApplyUpdated = Parameters<typeof subagentConflictChoiceAfterApply>[1];
type ApplyBlockedStatus = Parameters<typeof subagentWorktreeApplyBlockedReason>[0];
type Worktree = ReviewCardInput["worktree"];

type FixtureInput = {
  worktree?: Worktree | null;
  status?: ApplyBlockedStatus | null;
  applyBlockedReason?: string | null;
  busy?: string | null;
  mergeInProgress?: boolean;
  stats?: ReviewCardInput["stats"] | null;
  sessionId?: string;
  conflictChoiceSessionId?: string | null;
  updated?: ConflictChoiceAfterApplyUpdated;
  path?: string | null;
  sessions?: WatchPlanSessions;
  session?: ActionTargetsSession;
  parentCwd?: string | null;
};

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: FixtureInput; expected: unknown }[];
};

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/subagent-worktree-review.cases.json"),
    "utf8",
  ),
) as Fixture;

const opt = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

function required<T>(value: T | null | undefined, field: string): T {
  if (value === undefined || value === null) {
    throw new Error(`fixture input is missing ${field}`);
  }
  return value;
}

function run(operation: string, input: FixtureInput): unknown {
  switch (operation) {
    case "show":
      return shouldShowSubagentWorktreeReviewCard(opt(input.worktree));
    case "applyBlockedReason":
      return subagentWorktreeApplyBlockedReason(opt(input.status));
    case "reviewCard":
      return subagentWorktreeReviewCardModel({
        worktree: required(input.worktree, "worktree"),
        applyBlockedReason: opt(input.applyBlockedReason),
        busy: opt(input.busy),
        mergeInProgress: required(input.mergeInProgress, "mergeInProgress"),
        stats: opt(input.stats),
      });
    case "conflictChoice": {
      const conflictInput: ConflictChoiceInput = {
        worktree: required(input.worktree, "worktree"),
        busy: opt(input.busy),
      };
      return subagentConflictChoiceModel(conflictInput);
    }
    case "composerReplacement": {
      const replacementInput: ComposerReplacementInput = {
        sessionId: required(input.sessionId, "sessionId"),
        worktree: opt(input.worktree),
        conflictChoiceSessionId: opt(input.conflictChoiceSessionId),
      };
      return subagentComposerReplacement(replacementInput);
    }
    case "conflictChoiceAfterApply":
      return subagentConflictChoiceAfterApply(
        required(input.sessionId, "sessionId"),
        required(input.updated, "updated"),
      );
    case "normalizePath":
      return normalizeSubagentWorktreePath(opt(input.path));
    case "watchPlan":
      return subagentWorktreeWatchPlan(required(input.sessions, "sessions"));
    case "actionTargets":
      return subagentWorktreeActionTargets(
        required(input.session, "session"),
        opt(input.parentCwd),
      );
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

it("keeps the unfinished checkout inspectable without suggesting integration", () => {
  const card = subagentWorktreeReviewCardModel({
    worktree: {
      path: "/repo/child",
      branch: "child",
      baseSha: "base",
      integrationStatus: "incomplete",
    },
    applyBlockedReason: undefined,
    busy: undefined,
    mergeInProgress: false,
  });
  expect(card.title).toMatch(/unfinished/i);
  expect(card.actions.map(({ id }) => id)).toEqual(["review", "open", "cleanup"]);
  expect(card.actions[2]).toMatchObject({ label: "Discard unfinished work…", recommended: false });
});
