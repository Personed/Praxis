import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SkillInfo } from "../../../../shared/contracts";
import { buildSlashMenuItems, type SlashActionModel, type SlashCommand } from "./slashMenuModel";

type SlashMenuFixture = {
  version: number;
  cases: {
    name: string;
    input: {
      query: string;
      actions?: SlashActionModel[];
      skills?: SkillInfo[];
      commands?: SlashCommand[];
    };
    expected: unknown[];
  }[];
};

describe("slash menu shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/slash-menu.cases.json"),
      "utf8",
    ),
  ) as SlashMenuFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        buildSlashMenuItems({
          query: testCase.input.query,
          actions: testCase.input.actions ?? [],
          skills: testCase.input.skills ?? [],
          ...(testCase.input.commands ? { commands: testCase.input.commands } : {}),
        }),
      ).toEqual(testCase.expected);
    });
  }
});
