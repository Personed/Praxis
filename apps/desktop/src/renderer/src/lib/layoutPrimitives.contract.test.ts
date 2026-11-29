import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "./cn";
import { type WidthTierBreakpoints, widthTier } from "./useWidthTier";

type Fixture = {
  version: number;
  cases: {
    name: string;
    operation: "classNames" | "widthTier";
    input: Record<string, unknown>;
    expected: unknown;
  }[];
};

describe("layout primitives shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/layout-primitives.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "classNames") {
        expect(cn(...(testCase.input.values as Parameters<typeof cn>))).toBe(testCase.expected);
        return;
      }
      expect(
        widthTier(
          testCase.input.width as number,
          testCase.input.breakpoints as WidthTierBreakpoints,
        ),
      ).toBe(testCase.expected);
    });
  }
});
