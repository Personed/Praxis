import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addToChatShortcut,
  addToChatWidgetPosition,
  normalizeExcerptText,
  pageLocator,
} from "./domExcerptChrome";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/dom-excerpt-chrome.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("dom excerpt chrome shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(10));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        platform?: string;
        text?: string;
        left?: number;
        top?: number;
        viewportWidth?: number;
        page?: string;
      };
      const actual =
        testCase.operation === "shortcut"
          ? addToChatShortcut(input.platform ?? "")
          : testCase.operation === "normalize"
            ? normalizeExcerptText(input.text ?? "")
            : testCase.operation === "position"
              ? addToChatWidgetPosition(
                  { left: input.left ?? 0, top: input.top ?? 0 },
                  input.viewportWidth ?? 0,
                )
              : (pageLocator(input.page ?? "") ?? "");
      expect(actual).toEqual(testCase.expected);
    });
  }
});
