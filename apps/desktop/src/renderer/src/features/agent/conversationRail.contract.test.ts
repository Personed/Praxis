import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractRailEntries,
  messagePreview,
  previewLeftForRail,
  previewTopForAnchor,
  railEntryIndexAtClientY,
  railTrackHeight,
} from "./ConversationTimeline";
import type { TimelineBlock } from "./Timeline";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("conversation rail shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/conversation-rail.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "preview") {
        const input = testCase.input as unknown as { content: string; maxLength: number };
        expect(messagePreview(input.content, input.maxLength)).toBe(testCase.expected);
      } else if (testCase.operation === "extract") {
        const input = testCase.input as unknown as { blocks: TimelineBlock[] };
        expect(extractRailEntries(input.blocks)).toEqual(testCase.expected);
      } else if (testCase.operation === "track-height") {
        const input = testCase.input as unknown as { entryCount: number; tickPitch: number };
        expect(railTrackHeight(input.entryCount, input.tickPitch)).toBe(testCase.expected);
      } else if (testCase.operation === "hit-test") {
        const input = testCase.input as unknown as {
          clientY: number;
          trackTop: number;
          trackHeight: number;
          entryCount: number;
        };
        expect(
          railEntryIndexAtClientY(
            input.clientY,
            input.trackTop,
            input.trackHeight,
            input.entryCount,
          ) ?? null,
        ).toBe(testCase.expected);
      } else if (testCase.operation === "preview-top") {
        const input = testCase.input as unknown as {
          anchorY: number;
          previewHeight: number;
          viewportHeight: number;
          collisionPadding: number;
        };
        expect(
          previewTopForAnchor(
            input.anchorY,
            input.previewHeight,
            input.viewportHeight,
            input.collisionPadding,
          ),
        ).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as {
          railRight: number;
          previewWidth: number;
          viewportWidth: number;
          sideOffset: number;
          collisionPadding: number;
        };
        expect(
          previewLeftForRail(
            input.railRight,
            input.previewWidth,
            input.viewportWidth,
            input.sideOffset,
            input.collisionPadding,
          ),
        ).toBe(testCase.expected);
      }
    });
  }
});
