import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectActivityRunCard } from "./runCardProjection";
import type { TimelineBlock } from "./Timeline";

type RunCardFixture = {
  version: number;
  cases: {
    name: string;
    input: { now: number; blocks: TimelineBlock[] };
    expected: unknown;
  }[];
};

describe("run card shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/run-card.cases.json"), "utf8"),
  ) as RunCardFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(projectActivityRunCard(testCase.input.blocks, testCase.input.now)).toEqual(
        testCase.expected,
      );
    });
  }
});
