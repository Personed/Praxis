import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlanRef } from "../../../../shared/contracts";
import {
  canSubmitChatComposer,
  canSubmitPromptForSession,
  planSourceProjection,
  turnModelForPane,
} from "./ChatPane";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("chat submit shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/chat-submit.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      const actual =
        testCase.operation === "turn-model"
          ? turnModelForPane(String(input.defaultModel), input.sessionModel as string | undefined)
          : testCase.operation === "prompt-submit"
            ? canSubmitPromptForSession(
                input.workspace as never,
                String(input.sessionWorkspaceId),
                input.modelId as string | undefined,
              )
            : testCase.operation === "composer-submit"
              ? canSubmitChatComposer(input as never)
              : planSourceProjection(input.plan as PlanRef);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
