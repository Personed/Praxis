import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { updateToastContent } from "./updateToastContent";

type Fixture = {
  version: number;
  cases: { name: string; input: { state: unknown }; expected: unknown }[];
};

describe("update toast shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/update-toast.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        updateToastContent(testCase.input.state as Parameters<typeof updateToastContent>[0]) ??
          null,
      ).toEqual(testCase.expected);
    });
  }
});
