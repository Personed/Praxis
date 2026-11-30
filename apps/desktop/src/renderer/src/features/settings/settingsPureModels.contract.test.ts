import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approvalProjectLabel, approvalProjectTabs } from "./approvalProjectModel";
import { groupProviderModelsWithText } from "./providerModelGroupsModel";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("settings pure models shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/settings-pure-models.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      let actual: unknown;
      if (testCase.operation === "providerGroups") {
        actual = groupProviderModelsWithText(
          testCase.input.models as Parameters<typeof groupProviderModelsWithText>[0],
          testCase.input.groupTexts as Parameters<typeof groupProviderModelsWithText>[1],
        );
      } else if (testCase.operation === "projectLabel") {
        actual = approvalProjectLabel(
          testCase.input.rootPath as string,
          testCase.input.fallback as string,
        );
      } else {
        actual = approvalProjectTabs(
          testCase.input.cwd as string | undefined,
          testCase.input.workspaces as Parameters<typeof approvalProjectTabs>[1],
          testCase.input.fallback as string,
        );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
