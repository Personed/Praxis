import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { ModelInfo } from "../../../../shared/contracts";
import { cycleComposerMode } from "./Composer";
import { queuedPromptPreview } from "./QueuedPromptStrip";
import { isPickableModel } from "./SessionModelPicker";

type Fixture = {
  cycleCases: Array<{ name: string; input: "build" | "plan"; expected: string }>;
  queueCases: Array<{ name: string; input: string; expected: string }>;
  pickableCases: Array<{
    name: string;
    models: unknown[];
    modelId: string;
    expected: boolean;
  }>;
};

it("matches the shared composer helper fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/composer-misc.cases.json", "utf8"),
  ) as Fixture;
  for (const testCase of fixture.cycleCases) {
    expect(cycleComposerMode(testCase.input), testCase.name).toBe(testCase.expected);
  }
  for (const testCase of fixture.queueCases) {
    expect(queuedPromptPreview(testCase.input), testCase.name).toBe(testCase.expected);
  }
  for (const testCase of fixture.pickableCases) {
    expect(isPickableModel(testCase.models as ModelInfo[], testCase.modelId), testCase.name).toBe(
      testCase.expected,
    );
  }
});
