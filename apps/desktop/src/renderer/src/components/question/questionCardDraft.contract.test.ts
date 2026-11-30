import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { QuestionPrompt } from "../../../../shared/contracts";
import { initialDraft, questionKind } from "./QuestionCard";

type Fixture = {
  cases: Array<{
    name: string;
    question: unknown;
    kind: string;
    draft: { selected: string[]; custom: string };
  }>;
};

it("matches the shared question-card draft fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/question-card-draft.cases.json", "utf8"),
  ) as Fixture;
  for (const testCase of fixture.cases) {
    const question = testCase.question as QuestionPrompt;
    expect(questionKind(question), testCase.name).toBe(testCase.kind);
    expect(initialDraft(question), testCase.name).toEqual(testCase.draft);
  }
});
