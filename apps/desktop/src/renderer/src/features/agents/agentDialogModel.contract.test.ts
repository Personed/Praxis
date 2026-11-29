import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AgentDialogContext,
  type AgentDialogDraft,
  agentDialogError,
  needsProfileGeneration,
} from "./agentDialogModel";

type AgentDialogFixture = {
  version: number;
  cases: {
    name: string;
    operation: "error" | "profile";
    input: unknown;
    expected: unknown;
  }[];
};

describe("agent dialog shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agents/agent-dialog.cases.json"),
      "utf8",
    ),
  ) as AgentDialogFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "error") {
        const input = testCase.input as {
          draft: AgentDialogDraft;
          context: AgentDialogContext;
        };
        expect(agentDialogError(input.draft, input.context)).toBe(testCase.expected);
      } else {
        const input = testCase.input as { instructions: string; custom: boolean };
        expect(needsProfileGeneration({ instructions: input.instructions }, input.custom)).toBe(
          testCase.expected,
        );
      }
    });
  }
});
