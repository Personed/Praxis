import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { visibleSubagentPrompt } from "./subagentPrompt";

type Fixture = {
  cases: Array<{ name: string; text: string; expected: string }>;
};

it("matches the shared visible-subagent-prompt fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/subagent-prompt.cases.json", "utf8"),
  ) as Fixture;

  expect(fixture.cases).toHaveLength(5);
  for (const testCase of fixture.cases) {
    expect(visibleSubagentPrompt(testCase.text), testCase.name).toBe(testCase.expected);
  }
});
