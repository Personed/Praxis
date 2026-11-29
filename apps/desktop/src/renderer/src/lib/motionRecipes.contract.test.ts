import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  composerImageChipMotion,
  imageViewerMotion,
  motionCssValue,
  motionCssVar,
  motionOffset,
  motionPreset,
  motionTransition,
  navRailMotion,
  panelWidthMotion,
  queuedPromptMotion,
  reducedTarget,
  swapTransition,
  timelinePreviewMotion,
  tween,
} from "./motion";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("motion recipes shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/motion-recipes.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      switch (testCase.operation) {
        case "tween":
          actual = tween(
            input.duration as Parameters<typeof tween>[0],
            input.ease as Parameters<typeof tween>[1],
            input.extra as Parameters<typeof tween>[2],
          );
          break;
        case "transition":
          actual = motionTransition(
            input.transition as Parameters<typeof motionTransition>[0],
            input.reduced as Parameters<typeof motionTransition>[1],
          );
          break;
        case "offset":
          actual = motionOffset(
            input.value as Parameters<typeof motionOffset>[0],
            input.reduced as Parameters<typeof motionOffset>[1],
            input.rest as Parameters<typeof motionOffset>[2],
          );
          break;
        case "reduced-target":
          actual = reducedTarget(
            input.target as Parameters<typeof reducedTarget>[0],
            input.reduced as Parameters<typeof reducedTarget>[1],
          );
          break;
        case "preset":
          actual = motionPreset(
            input.name as Parameters<typeof motionPreset>[0],
            input.reduced as Parameters<typeof motionPreset>[1],
          );
          break;
        case "nav-rail":
          actual = navRailMotion(input.reduced as Parameters<typeof navRailMotion>[0]);
          break;
        case "queued":
          actual = queuedPromptMotion(input.reduced as Parameters<typeof queuedPromptMotion>[0]);
          break;
        case "swap":
          actual = swapTransition(
            input.transition as Parameters<typeof swapTransition>[0],
            input.reduced as Parameters<typeof swapTransition>[1],
          );
          break;
        case "image-viewer":
          actual = imageViewerMotion(input.reduced as Parameters<typeof imageViewerMotion>[0]);
          break;
        case "chip":
          actual = composerImageChipMotion(
            input.reduced as Parameters<typeof composerImageChipMotion>[0],
          );
          break;
        case "panel":
          actual = panelWidthMotion(
            input.full as Parameters<typeof panelWidthMotion>[0],
            input.reduced as Parameters<typeof panelWidthMotion>[1],
          );
          break;
        case "css-var":
          actual = motionCssVar(
            input.kind as Parameters<typeof motionCssVar>[0],
            input.name as Parameters<typeof motionCssVar>[1],
          );
          break;
        case "css-value":
          actual = motionCssValue(
            input.kind as Parameters<typeof motionCssValue>[0],
            input.name as Parameters<typeof motionCssValue>[1],
          );
          break;
        default:
          actual = timelinePreviewMotion(
            input.reduced as Parameters<typeof timelinePreviewMotion>[0],
          );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
