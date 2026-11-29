import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TimelineBlock } from "./Timeline";
import { splitTimelinePresentation } from "./timelinePresentation";

type TimelinePresentationFixture = {
  version: number;
  cases: {
    name: string;
    operation: "split";
    input: never;
    expected: unknown;
  }[];
};

describe("timeline presentation shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/timeline-presentation.cases.json"),
      "utf8",
    ),
  ) as TimelinePresentationFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as { blocks: TimelineBlock[] };
      expect(splitTimelinePresentation(input.blocks)).toEqual(testCase.expected);
    });
  }
});
