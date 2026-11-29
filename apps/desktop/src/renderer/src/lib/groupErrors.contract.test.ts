import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeGroupErrorMessage } from "../../../shared/group-errors";

type Fixture = {
  version: number;
  cases: { name: string; input: string; expected: unknown }[];
};

describe("group error wire format shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../ui-contracts/agent/group-errors.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const actual = decodeGroupErrorMessage(new Error(testCase.input));
      expect({ code: actual.code ?? null, message: actual.message }).toEqual(testCase.expected);
    });
  }
});
