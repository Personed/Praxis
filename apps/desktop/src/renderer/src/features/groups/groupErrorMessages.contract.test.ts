import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeGroupError, groupErrorMessage } from "./groupErrors";

type Fixture = {
  cases: {
    name: string;
    kind: "message" | "describe";
    input: { code?: string; text?: string; locale: string | null };
    expected: string;
  }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/group-error-messages.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("group error messages shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(105));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const locale = testCase.input.locale;
      const actual =
        testCase.kind === "message"
          ? groupErrorMessage(
              testCase.input.code as Parameters<typeof groupErrorMessage>[0],
              locale,
            )
          : describeGroupError(testCase.input.text, locale);
      expect(actual).toBe(testCase.expected);
    });
  }
});
