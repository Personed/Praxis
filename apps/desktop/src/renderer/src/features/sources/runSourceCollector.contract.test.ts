import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectRunSources, type RunSource, RunSourceAttributionError } from "./runSources";

type Fixture = {
  cases: {
    name: string;
    operation: string;
    input: { targetRunId: string; events: Record<string, unknown>[] };
    expected: unknown;
  }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/run-source-collector.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("run source collector shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(5));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const items = testCase.input.events.map((event, index) => ({ id: `event-${index}`, event }));
      let actual: unknown;
      try {
        actual = collectRunSources(items as never, testCase.input.targetRunId).map(
          (source: RunSource) => JSON.parse(JSON.stringify(source)),
        );
      } catch (error) {
        actual = error instanceof RunSourceAttributionError ? "attribution" : "limit";
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
