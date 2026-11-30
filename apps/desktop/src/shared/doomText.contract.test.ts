import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type DoomTextKey, doomText } from "./doom-text";

type Fixture = {
  cases: { name: string; key: DoomTextKey; locale?: string | null; expected: string }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/doom-text.cases.json"), "utf8"),
) as Fixture;

describe("doom text shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(54));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(doomText(testCase.key, testCase.locale)).toBe(testCase.expected);
    });
  }
});
