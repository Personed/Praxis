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
  cases: { name: string; operation: string; input: never; expected: unknown }[];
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
      const input = testCase.input as Record<string, never>;
      let actual: unknown;
      switch (testCase.operation) {
        case "tween":
          actual = tween(input.duration, input.ease, input.extra);
          break;
        case "transition":
          actual = motionTransition(input.transition, input.reduced);
          break;
        case "offset":
          actual = motionOffset(input.value, input.reduced, input.rest);
          break;
        case "reduced-target":
          actual = reducedTarget(input.target, input.reduced);
          break;
        case "preset":
          actual = motionPreset(input.name, input.reduced);
          break;
        case "nav-rail":
          actual = navRailMotion(input.reduced);
          break;
        case "queued":
          actual = queuedPromptMotion(input.reduced);
          break;
        case "swap":
          actual = swapTransition(input.transition, input.reduced);
          break;
        case "image-viewer":
          actual = imageViewerMotion(input.reduced);
          break;
        case "chip":
          actual = composerImageChipMotion(input.reduced);
          break;
        case "panel":
          actual = panelWidthMotion(input.full, input.reduced);
          break;
        case "css-var":
          actual = motionCssVar(input.kind, input.name);
          break;
        case "css-value":
          actual = motionCssValue(input.kind, input.name);
          break;
        default:
          actual = timelinePreviewMotion(input.reduced);
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
