import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildModelPickerGroups, type PickableModel } from "./modelPickerModels";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: { models: PickableModel[]; savedModelId?: string | null };
    expected: unknown;
  }[];
};

describe("model picker shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../ui-contracts/agent/model-picker.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(buildModelPickerGroups(testCase.input.models, testCase.input.savedModelId)).toEqual(
        testCase.expected,
      );
    });
  }
});
