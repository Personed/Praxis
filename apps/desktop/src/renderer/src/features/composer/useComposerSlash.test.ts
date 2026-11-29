import { describe, expect, it } from "vitest";
import type { SkillInfo } from "../../../../shared/contracts";
import {
  BUILTIN_COMMANDS,
  buildSlashMenuItems,
  filterSlashCommands,
  getSlashQuery,
} from "./slashMenuModel";

const releaseNotesSkill: SkillInfo = {
  name: "release-notes",
  description: "Draft release notes",
  scope: "workspace",
  source: ".modus",
  path: "/repo/.modus/skills/release-notes/SKILL.md",
  enabled: true,
  allowImplicitInvocation: true,
};

describe("getSlashQuery", () => {
  it("opens for a bare slash", () => {
    expect(getSlashQuery("/")).toEqual({ start: 0, query: "" });
  });

  it("opens for slash tokens after existing text", () => {
    expect(getSlashQuery("请你使用 /ponytail")).toEqual({ start: 5, query: "ponytail" });
  });

  it("does not open for URL path slashes", () => {
    expect(getSlashQuery("open https://example.com/docs")).toBeUndefined();
  });
});

describe("slash menu model", () => {
  it("matches built-in commands by name or description", () => {
    expect(filterSlashCommands("review").map((command) => command.name)).toEqual(["code-review"]);
    expect(filterSlashCommands("")).toHaveLength(BUILTIN_COMMANDS.length);
  });

  it("keeps display order as actions, skills, then built-in commands", () => {
    const items = buildSlashMenuItems({
      query: "",
      actions: [
        {
          kind: "action",
          key: "action:open-pr",
          name: "open-pr",
          description: "Open the active pull request",
        },
      ],
      skills: [releaseNotesSkill],
    });

    expect(items.map((item) => item.kind)).toEqual([
      "action",
      "skill",
      "command",
      "command",
      "command",
      "command",
    ]);
    expect(items[1]).toMatchObject({
      key: "skill:/repo/.modus/skills/release-notes/SKILL.md",
      name: "release-notes",
    });
  });

  it("filters every item source with the same query semantics", () => {
    const items = buildSlashMenuItems({
      query: "release",
      actions: [
        {
          kind: "action",
          key: "action:open-pr",
          name: "open-pr",
          description: "Open the active pull request",
        },
      ],
      skills: [releaseNotesSkill],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "skill", name: "release-notes" });
  });
});
