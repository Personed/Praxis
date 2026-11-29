import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { optimisticUserPromptEvents } from "./agentEventHub";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: Parameters<typeof optimisticUserPromptEvents>[0];
    expected: unknown;
  }[];
};

describe("optimistic user prompt events shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/optimistic-events.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () =>
      expect(optimisticUserPromptEvents(testCase.input)).toEqual(testCase.expected),
    );
  }
});
