import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { visibleSubagentPrompt } from "../../lib/subagentPrompt";

type SubagentPromptFixture = {
  version: number;
  cases: {
    name: string;
    operation: "visible";
    input: { text: string };
    expected: string;
  }[];
};

describe("subagent prompt shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/subagent-prompt.cases.json"),
      "utf8",
    ),
  ) as SubagentPromptFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(visibleSubagentPrompt(testCase.input.text)).toBe(testCase.expected);
    });
  }
});
