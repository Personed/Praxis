import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SettingsTextKey } from "../../../../shared/settings-text";
import type { SettingsTextFn } from "../../lib/settingsText";
import { hasLiveFilesWatch } from "../files/hasLiveFilesWatch";
import { shouldSkipPdfRefit } from "../preview/engines/pdfFit";
import { groupProviderModels } from "./modelListUtils";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

const keyToLabel: Partial<Record<SettingsTextKey, string>> = {
  "settings.providers.groupEnabled": "enabledTitle",
  "settings.providers.groupEnabledDescription": "enabledDescription",
  "settings.providers.groupThinking": "thinkingTitle",
  "settings.providers.groupThinkingDescription": "thinkingDescription",
  "settings.providers.groupStandard": "standardTitle",
  "settings.providers.groupStandardDescription": "standardDescription",
};

function textFor(labels: Record<string, string>): SettingsTextFn {
  const t = ((key: SettingsTextKey) => labels[keyToLabel[key] ?? ""] ?? key) as SettingsTextFn;
  t.plural = () => "";
  t.locale = "en";
  return t;
}

describe("utility gates shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/utility-gates.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "models"
          ? groupProviderModels(
              input.models as Parameters<typeof groupProviderModels>[0],
              textFor(input.labels as Record<string, string>),
            )
          : testCase.operation === "watch"
            ? hasLiveFilesWatch({
                ...(input.watch ? { watch: () => undefined } : {}),
                ...(input.unwatch ? { unwatch: () => undefined } : {}),
                ...(input.onChanged ? { onChanged: () => undefined } : {}),
              })
            : shouldSkipPdfRefit(
                input.lastFitWidth as number,
                input.fitWidth as number,
                input.epsilon as number,
              );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
