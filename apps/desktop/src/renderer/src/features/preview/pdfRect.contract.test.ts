import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ClientRectBox,
  dragBoxMeetsMinimum,
  normalizedDragBox,
  rectsOverlap,
} from "./pdfRectExcerpt";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("pdf rectangle shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../../ui-contracts/agent/pdf-rect.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      if (testCase.operation === "overlap") {
        expect(rectsOverlap(input.a as ClientRectBox, input.b as ClientRectBox)).toBe(
          testCase.expected,
        );
      } else if (testCase.operation === "normalize") {
        expect(
          normalizedDragBox(
            input.originX as number,
            input.originY as number,
            input.clientX as number,
            input.clientY as number,
          ),
        ).toEqual(testCase.expected);
      } else {
        expect(dragBoxMeetsMinimum(input.box as ClientRectBox, input.minimum as number)).toBe(
          testCase.expected,
        );
      }
    });
  }
});
