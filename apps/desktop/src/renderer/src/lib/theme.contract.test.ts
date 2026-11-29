import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveThemePreference } from "./theme";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: {
      preference: Parameters<typeof resolveThemePreference>[0];
      systemPrefersLight: boolean;
      activeLook: Parameters<typeof resolveThemePreference>[2];
    };
    expected: string;
  }[];
};

describe("theme shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../ui-contracts/agent/theme.cases.json"), "utf8"),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        resolveThemePreference(
          testCase.input.preference,
          testCase.input.systemPrefersLight,
          testCase.input.activeLook,
        ),
      ).toBe(testCase.expected);
    });
  }
});
