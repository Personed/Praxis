import type { SkillInfo } from "../../../../shared/contracts";

/**
 * A built-in command applies a fixed instruction to the prompt without needing
 * a skill file on disk. Selecting one rewrites the composer with its prefix so
 * the user can keep typing the target of the command.
 */
export type SlashCommand = {
  name: string;
  description: string;
  /** Text the composer is seeded with when the command is chosen. */
  prefix: string;
};

export const BUILTIN_COMMANDS: SlashCommand[] = [
  {
    name: "explain",
    description: "Explain without changing code",
    prefix: "Explain the following without changing any code:\n\n",
  },
  {
    name: "code-review",
    description: "Review code instead of editing it",
    prefix:
      "Review the code or diff below instead of editing it. Call out bugs, risks, and concrete improvements:\n\n",
  },
  {
    name: "write-tests",
    description: "Write or update tests for the target",
    prefix: "Write or update tests for the following. Cover edge cases and failure paths:\n\n",
  },
  {
    name: "find-bug",
    description: "Hunt down the root cause of a bug",
    prefix:
      "Investigate and find the root cause of this bug. Read the relevant code before proposing a fix:\n\n",
  },
];

/** Minimum shape a host-specific slash action must provide to join the menu. */
export type SlashActionModel = {
  kind: "action";
  key: string;
  name: string;
  description: string;
};

export type SlashSkillItem = {
  kind: "skill";
  key: string;
  name: string;
  description: string;
  skill: SkillInfo;
};

export type SlashCommandItem = {
  kind: "command";
  key: string;
  name: string;
  description: string;
  command: SlashCommand;
};

export type SlashMenuItem<TAction extends SlashActionModel = SlashActionModel> =
  | TAction
  | SlashSkillItem
  | SlashCommandItem;

/** Active when the text immediately before the caret ends in `/token`. */
export function getSlashQuery(value: string): { start: number; query: string } | undefined {
  const match = /(?:^|\s)\/([A-Za-z0-9/_-]*)$/.exec(value);
  if (!match || match.index === undefined) {
    return undefined;
  }
  return { start: match.index + match[0].indexOf("/"), query: match[1] ?? "" };
}

function matchesQuery(name: string, description: string, query: string): boolean {
  const needle = query.toLowerCase();
  return (
    !needle || name.toLowerCase().includes(needle) || description.toLowerCase().includes(needle)
  );
}

export function filterSlashCommands(
  query: string,
  commands: readonly SlashCommand[] = BUILTIN_COMMANDS,
): SlashCommand[] {
  return commands.filter((command) => matchesQuery(command.name, command.description, query));
}

export function filterSlashSkills(query: string, skills: readonly SkillInfo[]): SkillInfo[] {
  return skills.filter((skill) => matchesQuery(skill.name, skill.description, query));
}

/**
 * Build the flat slash-menu list in display order. This pure projection is the
 * part a Dioxus/Rust composer plugin must preserve; React only owns loading,
 * focus, and event delivery around it.
 */
export function buildSlashMenuItems<TAction extends SlashActionModel>(input: {
  query: string;
  actions: readonly TAction[];
  skills: readonly SkillInfo[];
  commands?: readonly SlashCommand[];
}): SlashMenuItem<TAction>[] {
  const commands = input.commands ?? BUILTIN_COMMANDS;
  return [
    ...input.actions.filter((action) => matchesQuery(action.name, action.description, input.query)),
    ...filterSlashSkills(input.query, input.skills).map(
      (skill): SlashSkillItem => ({
        kind: "skill",
        key: `skill:${skill.path}`,
        name: skill.name,
        description: skill.description,
        skill,
      }),
    ),
    ...filterSlashCommands(input.query, commands).map(
      (command): SlashCommandItem => ({
        kind: "command",
        key: `command:${command.name}`,
        name: command.name,
        description: command.description,
        command,
      }),
    ),
  ];
}

/** Keeps the slash highlight on an existing row; an empty list highlights 0. */
export function clampSlashActiveIndex(index: number, count: number): number {
  return Math.min(index, Math.max(0, count - 1));
}
