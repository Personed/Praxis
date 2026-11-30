import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { currentRunStage, runStageText, toolStage } from "./runStage";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("run stage shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/run-stage.cases.json"), "utf8"),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "toolStage") {
        const input = testCase.input as { toolName: string; args?: unknown };
        expect(toolStage(input.toolName, input.args)).toEqual(testCase.expected);
      } else if (testCase.operation === "currentRunStage") {
        const input = testCase.input as {
          events: Parameters<typeof currentRunStage>[0];
        };
        expect(currentRunStage(input.events)).toEqual(testCase.expected);
      } else {
        expect(runStageText(testCase.input as Parameters<typeof runStageText>[0])).toEqual(
          testCase.expected,
        );
      }
    });
  }
});
