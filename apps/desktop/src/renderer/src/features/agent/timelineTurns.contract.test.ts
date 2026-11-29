import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blockRenderKeys,
  groupTurnWork,
  groupWorkItems,
  segmentTurns,
  visibleTimelineBlocks,
} from "./Timeline";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("timeline turns shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/timeline-turns.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "render-keys") {
        const input = testCase.input as unknown as { blocks: never[] };
        expect(blockRenderKeys(input.blocks)).toEqual(testCase.expected);
      } else if (testCase.operation === "segment-turns") {
        const input = testCase.input as unknown as { blocks: never[]; keys: string[] };
        expect(segmentTurns(input.blocks, input.keys)).toEqual(testCase.expected);
      } else if (testCase.operation === "group-work-items") {
        const input = testCase.input as unknown as { items: never[] };
        expect(groupWorkItems(input.items)).toEqual(testCase.expected);
      } else if (testCase.operation === "group-turn-work") {
        const input = testCase.input as unknown as { blocks: never[] };
        expect(groupTurnWork(input.blocks)).toEqual(testCase.expected);
      } else {
        const input = testCase.input as unknown as { blocks: never[] };
        expect(visibleTimelineBlocks(input.blocks)).toEqual(testCase.expected);
      }
    });
  }
});
