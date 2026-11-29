import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lookupModel, modelIdentityLabel } from "./modelIdentity";
import {
  modelThinkingOptions,
  selectedThinkingLabel,
  selectedThinkingOption,
} from "./modelThinking";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("model thinking shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/model-thinking.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const model = input.model as Parameters<typeof modelThinkingOptions>[0];
      const actual =
        testCase.operation === "lookup"
          ? (lookupModel(
              input.models as Parameters<typeof lookupModel>[0],
              input.modelId as string,
            ) ?? null)
          : testCase.operation === "options"
            ? modelThinkingOptions(model)
            : testCase.operation === "selected"
              ? selectedThinkingOption(model)
              : testCase.operation === "label"
                ? selectedThinkingLabel(model)
                : modelIdentityLabel(model as Parameters<typeof modelIdentityLabel>[0]);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
