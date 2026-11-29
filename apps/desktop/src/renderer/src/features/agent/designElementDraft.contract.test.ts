import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addDesignElementToDraft } from "./ChatPane";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: {
      draft: Parameters<typeof addDesignElementToDraft>[0];
      event: Parameters<typeof addDesignElementToDraft>[1];
    };
    expected: unknown;
  }[];
};

describe("design element draft shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/design-element-draft.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(addDesignElementToDraft(testCase.input.draft, testCase.input.event)).toEqual(
        testCase.expected,
      );
    });
  }
});
