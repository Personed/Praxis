import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../../shared/contracts";
import { currentRunStage } from "./runStage";

type Fixture = {
  version: number;
  cases: { name: string; input: { events: { event: AgentEvent }[] }; expected: unknown }[];
};

describe("run stage shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/run-stage.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(currentRunStage(testCase.input.events)).toEqual(testCase.expected);
    });
  }
});
