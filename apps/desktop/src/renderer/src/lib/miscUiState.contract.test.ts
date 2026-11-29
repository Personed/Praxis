import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trimIncompleteTrailingTag } from "../features/agent/VisualToolCard";
import { beginResizeGesture, endResizeGesture } from "./resizeGesture";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};

describe("misc UI state shared contracts", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/misc-ui-state.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "trim-tag") {
        expect(trimIncompleteTrailingTag((testCase.input as { html: string }).html)).toBe(
          testCase.expected,
        );
        return;
      }
      const state = structuredClone(testCase.input) as {
        cursorHost: { style: { cursor: string; userSelect: string } };
        handle: { dataset: DOMStringMap };
      };
      if (testCase.operation === "resize-begin") {
        beginResizeGesture(state.cursorHost, state.handle);
      } else {
        endResizeGesture(state.cursorHost, state.handle);
      }
      expect(state).toEqual(testCase.expected);
    });
  }
});
