import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent, SessionRunStatus } from "../../../../shared/contracts";
import { isChatRunning, latestSessionStatus } from "./runState";

type RunStateFixture = {
  version: number;
  cases: { name: string; operation: "latest" | "running"; input: never; expected: unknown }[];
};

describe("run state shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/run-state.cases.json"), "utf8"),
  ) as RunStateFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "latest") {
        const input = testCase.input as unknown as { events: { event: AgentEvent }[] };
        expect(latestSessionStatus(input.events)).toEqual(testCase.expected);
      } else {
        const input = testCase.input as unknown as {
          status: SessionRunStatus;
          aborting: boolean;
          pendingPrompt: boolean;
        };
        expect(isChatRunning(input)).toBe(testCase.expected);
      }
    });
  }
});
