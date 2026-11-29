import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildPlanMessage } from "./plan-message";
import { matchSystemLanguage, resolveUiLanguage, type UiLanguagePreference } from "./ui-language";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/ui-language-plan.cases.json"), "utf8"),
) as Fixture;

describe("ui language and plan message shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(17));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        preference?: UiLanguagePreference;
        systemLocales?: string[];
        plan?: Parameters<typeof buildPlanMessage>[0];
      };
      const actual =
        testCase.operation === "match-language"
          ? matchSystemLanguage(input.systemLocales ?? [])
          : testCase.operation === "resolve-language"
            ? resolveUiLanguage(input.preference ?? "system", input.systemLocales ?? [])
            : buildPlanMessage(
                input.plan ??
                  ({ title: "", path: "", todos: [] } as unknown as Parameters<
                    typeof buildPlanMessage
                  >[0]),
              );
      expect(JSON.parse(JSON.stringify(actual))).toEqual(testCase.expected);
    });
  }
});
