import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AppearancePreferences,
  type AppearanceSetInput,
  applyAppearanceInput,
  effectiveThemeFor,
  effectiveTransparency,
  type OsAppearance,
  resolveAppearance,
  solidWindowBackground,
  themeSourceFor,
  windowSymbolColor,
} from "./appearance";
import { joinCommandLine, splitCommandLine } from "./command-line";
import { resolveWindowAppearance, type WindowAppearance } from "./window-appearance";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/appearance-command.cases.json"), "utf8"),
) as Fixture;

describe("appearance and command-line shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(32));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        line?: string;
        parts?: string[];
        platform?: string;
        systemVersion?: string;
        theme?: "system" | "light" | "dark" | "dark-plus";
        osDark?: boolean;
        preferences?: AppearancePreferences;
        input?: AppearanceSetInput;
        window?: WindowAppearance;
        os?: OsAppearance;
        effectiveTheme?: "dark" | "light";
      };
      const actual =
        testCase.operation === "split"
          ? splitCommandLine(input.line ?? "")
          : testCase.operation === "join"
            ? joinCommandLine(input.parts ?? [])
            : testCase.operation === "window"
              ? resolveWindowAppearance(input.platform ?? "", input.systemVersion ?? "")
              : testCase.operation === "theme-source"
                ? themeSourceFor(input.theme ?? "dark")
                : testCase.operation === "effective-theme"
                  ? effectiveThemeFor(input.theme ?? "dark", input.osDark ?? false)
                  : testCase.operation === "effective-transparency"
                    ? effectiveTransparency(input.preferences ?? { transparency: "sidebar" })
                    : testCase.operation === "apply-input"
                      ? applyAppearanceInput(
                          input.preferences ?? {
                            theme: "dark",
                            transparency: "sidebar",
                            look: "new",
                          },
                          input.input ?? {},
                        )
                      : testCase.operation === "resolve"
                        ? JSON.parse(
                            JSON.stringify(
                              resolveAppearance({
                                window: input.window ?? { chrome: "system", glass: "solid" },
                                preferences: input.preferences ?? {
                                  theme: "dark",
                                  transparency: "sidebar",
                                  look: "new",
                                },
                                os: input.os ?? {
                                  dark: false,
                                  reducedTransparency: false,
                                  highContrast: false,
                                },
                              }),
                            ),
                          )
                        : testCase.operation === "solid-bg"
                          ? solidWindowBackground({
                              effectiveTheme: input.effectiveTheme ?? "dark",
                              look: "new",
                            })
                          : windowSymbolColor({
                              effectiveTheme: input.effectiveTheme ?? "dark",
                              look: "new",
                            });
      expect(actual).toEqual(testCase.expected);
    });
  }
});
