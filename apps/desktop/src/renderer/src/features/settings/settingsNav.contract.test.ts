import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filterSettingsNav, groupSettingsNav } from "./settingsNav";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("settings nav shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/settings-nav.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "filter"
          ? filterSettingsNav(
              input.items as Parameters<typeof filterSettingsNav>[0],
              input.query as string,
            )
          : groupSettingsNav(
              input.items as Parameters<typeof groupSettingsNav>[0],
              input.groups as Parameters<typeof groupSettingsNav>[1],
            );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
