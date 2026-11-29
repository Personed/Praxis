import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ICON, ICON_STROKE } from "./uiDensity";
import { clipFadeClipped } from "./useClipFade";
import { scrollFadeEdges } from "./useScrollFade";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../ui-contracts/agent/scroll-fade.cases.json"), "utf8"),
) as Fixture;

describe("scroll fade shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(9));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        scrollHeight?: number;
        clientHeight?: number;
        scrollTop?: number;
        name?: keyof typeof ICON;
      };
      const actual =
        testCase.operation === "clip"
          ? clipFadeClipped(input.scrollHeight ?? 0, input.clientHeight ?? 0)
          : testCase.operation === "edges"
            ? scrollFadeEdges(
                input.scrollTop ?? 0,
                input.scrollHeight ?? 0,
                input.clientHeight ?? 0,
              )
            : testCase.operation === "size"
              ? (ICON[input.name ?? "xs"] ?? 0)
              : (ICON_STROKE[input.name ?? "xs"] ?? 0);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
