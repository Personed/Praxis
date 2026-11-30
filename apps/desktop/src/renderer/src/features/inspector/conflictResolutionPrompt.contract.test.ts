import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { AgentSessionInfo } from "../../../../shared/contracts";
import { formatConflictResolutionPrompt } from "./SubagentsPanel";

type Fixture = {
  cases: Array<{
    name: string;
    parentCwd: string | null;
    session: unknown;
    expected: string;
  }>;
};

it("matches the shared conflict-resolution prompt fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/conflict-resolution-prompt.cases.json", "utf8"),
  ) as Fixture;
  for (const testCase of fixture.cases) {
    expect(
      formatConflictResolutionPrompt(
        testCase.session as AgentSessionInfo,
        testCase.parentCwd ?? undefined,
      ),
      testCase.name,
    ).toBe(testCase.expected);
  }
});
