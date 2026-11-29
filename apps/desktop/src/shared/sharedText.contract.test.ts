import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type MainTextKey, mainText } from "./main-text";
import { type ModusTextKey, modusText } from "./modus-text";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/shared-text.cases.json"), "utf8"),
) as Fixture;
describe("shared text catalogs contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(7));
  for (const testCase of fixture.cases)
    it(testCase.name, () => {
      const input = testCase.input as {
        key?: string;
        locale?: string;
        vars?: Record<string, string | number>;
      };
      const actual =
        testCase.operation === "main"
          ? mainText(input.key as MainTextKey, input.locale, input.vars)
          : modusText(input.key as ModusTextKey, input.locale, input.vars);
      expect(actual).toEqual(testCase.expected);
    });
});
