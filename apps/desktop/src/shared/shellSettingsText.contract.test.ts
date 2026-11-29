import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type SettingsPluralTextBase,
  type SettingsTextKey,
  settingsPluralText,
  settingsText,
} from "./settings-text";
import { type ShellTextKey, shellText } from "./shell-text";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/shell-settings-text.cases.json"), "utf8"),
) as Fixture;

describe("shell and settings text shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(39));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        key?: string;
        base?: string;
        count?: number;
        locale?: string | null;
        vars?: Record<string, string | number>;
      };
      const actual: unknown =
        testCase.operation === "shell"
          ? shellText(input.key as ShellTextKey, input.locale, input.vars)
          : testCase.operation === "settings"
            ? settingsText(input.key as SettingsTextKey, input.locale, input.vars)
            : settingsPluralText(
                input.base as SettingsPluralTextBase,
                input.count ?? 0,
                input.locale,
                input.vars,
              );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
