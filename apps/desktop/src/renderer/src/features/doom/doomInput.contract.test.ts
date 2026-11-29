import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dosKey, physicalCode } from "./input-controller";

type Fixture = {
  cases: {
    name: string;
    kind: "dosKey" | "physical";
    input: unknown;
    expected: unknown;
  }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../../ui-contracts/agent/doom-input.cases.json"), "utf8"),
) as Fixture;

describe("doom input shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(41));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const actual =
        testCase.kind === "dosKey"
          ? (dosKey(testCase.input as string) ?? null)
          : physicalCode(testCase.input as Pick<KeyboardEvent, "code" | "key">);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
