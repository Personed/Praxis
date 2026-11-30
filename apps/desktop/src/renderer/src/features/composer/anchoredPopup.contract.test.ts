import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { anchoredPopupStyle, type AnchoredPopupKind } from "./useAnchoredPopupStyle";

type Fixture = {
  cases: Array<{
    name: string;
    rect: { left: number; top: number; width: number };
    viewportHeight: number;
    kind: AnchoredPopupKind;
    expected: Record<string, string | number>;
  }>;
};

it("matches the shared anchored popup geometry fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/anchored-popup.cases.json", "utf8"),
  ) as Fixture;

  expect(fixture.cases).toHaveLength(5);
  for (const testCase of fixture.cases) {
    expect(
      anchoredPopupStyle(testCase.rect, testCase.viewportHeight, testCase.kind),
      testCase.name,
    ).toEqual(testCase.expected);
  }
});
