import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  AgentSessionInfo,
  SubagentActivity,
  SubagentStatus,
} from "../../../../shared/contracts";
import {
  isSubagentSessionLive,
  isSubagentSessionWorking,
  subagentActivityLabel,
  subagentColor,
} from "./subagentUi";

type SubagentFixture = {
  version: number;
  cases: {
    name: string;
    operation: "live" | "working" | "color" | "activity";
    input: never;
    expected: unknown;
  }[];
};

describe("subagent UI shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/subagent-ui.cases.json"),
      "utf8",
    ),
  ) as SubagentFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "live") {
        const input = testCase.input as unknown as { status: AgentSessionInfo["status"] };
        expect(isSubagentSessionLive(input.status)).toBe(testCase.expected);
      } else if (testCase.operation === "working") {
        const input = testCase.input as unknown as { status: AgentSessionInfo["status"] };
        expect(isSubagentSessionWorking(input.status)).toBe(testCase.expected);
      } else if (testCase.operation === "color") {
        const input = testCase.input as unknown as { id: string };
        expect(subagentColor(input.id)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as {
          status: SubagentStatus;
          activity: SubagentActivity | null;
        };
        expect(subagentActivityLabel(input.status, input.activity ?? undefined)).toBe(
          testCase.expected,
        );
      }
    });
  }
});
