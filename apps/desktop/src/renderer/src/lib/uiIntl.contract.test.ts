import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatUiCompactAge, formatUiRelativeTime } from "./uiIntl";

type Fixture = {
  cases: {
    name: string;
    kind: "compact" | "relative";
    input: { elapsedMs: number; locale: string; maxUnit?: "week" | "day" };
    expected: string;
  }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../ui-contracts/agent/ui-intl.cases.json"), "utf8"),
) as Fixture;

describe("ui intl shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(336));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const { elapsedMs, locale, maxUnit } = testCase.input;
      const actual =
        testCase.kind === "compact"
          ? formatUiCompactAge(elapsedMs, locale)
          : formatUiRelativeTime(elapsedMs, {
              locale,
              ...(maxUnit === undefined ? {} : { maxUnit }),
            });
      expect(actual).toBe(testCase.expected);
    });
  }
});
