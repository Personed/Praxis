import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ConfigScope, SubagentDetail } from "../../shared/contracts";
import { normalizeSkillName, parseFrontmatter } from "../skills/skills-config";
import { BUILTIN_SUBAGENTS, type BuiltinSubagentRole } from "./builtin-subagents";
import { listModels } from "./model-service";

const USER_AGENT_FAMILIES = [".codex", ".claude", ".cursor", ".modus"] as const;
const WORKSPACE_AGENT_FAMILIES = [".codex", ".claude", ".cursor", ".modus"] as const;
const SUBAGENTS_MANIFEST_BUDGET = 8000;

type AgentRoot = { dir: string; source: string; scope: ConfigScope };
type FrontmatterValue = string | string[];

export type ParsedSubagent = {
  name: string;
  description: string;
  model: string;
  readOnly: boolean;
  tools?: string[];
  disallowedTools?: string[];
  isolation: "shared" | "worktree";
  body: string;
};

export type AvailableSubagentProfile = {
  name: string;
  role?: BuiltinSubagentRole;
  description: string;
  model: string;
  readOnly: boolean;
  tools?: string[];
  disallowedTools?: string[];
  isolation: "shared" | "worktree";
  source: "builtin" | "user" | "workspace";
  path?: string;
  body: string;
};

export function parseSubagent(text: string, fallbackName: string): ParsedSubagent {
  const { data, body } = parseFrontmatter(text);
  const name = normalizeSkillName(
    (typeof data.name === "string" && data.name.trim()) || fallbackName,
  );
  const description =
    (typeof data.description === "string" && foldPlainScalar(data.description.split(/\r?\n/))) ||
    firstNonHeadingLine(body) ||
    "";
  const tools = asStringArray(data.tools);
  const disallowedTools = asStringArray(data.disallowedtools ?? data["disallowed-tools"]);
  return {
    name,
    description,
    model: scalar(data.model) || "inherit",
    readOnly: asBoolean(data.readonly, false),
    ...(tools ? { tools } : {}),
    ...(disallowedTools ? { disallowedTools } : {}),
    isolation: asIsolation(data.isolation),
    body,
  };
}

export function subagentRoots(cwd: string, home: string = homedir()): AgentRoot[] {
  const roots: AgentRoot[] = [];
  for (const family of USER_AGENT_FAMILIES) {
    roots.push({ dir: join(home, family, "agents"), source: family, scope: "user" });
  }
  for (const family of WORKSPACE_AGENT_FAMILIES) {
    roots.push({ dir: join(cwd, family, "agents"), source: family, scope: "workspace" });
  }
  return roots;
}

export function loadWorkspaceSubagents(cwd: string, home: string = homedir()): SubagentDetail[] {
  const byName = new Map<string, SubagentDetail>();
  for (const root of subagentRoots(cwd, home)) {
    for (const file of subagentFilesIn(root)) {
      const subagent = loadSubagentFromFile(file, root);
      if (subagent) {
        byName.set(subagent.name, subagent);
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveSubagent(cwd: string, name: string): SubagentDetail | undefined {
  const normalized = normalizeSkillName(name);
  return loadWorkspaceSubagents(cwd).find((subagent) => subagent.name === normalized);
}

/** Runtime catalog: built-in defaults first, then workspace-winning Markdown profiles. */
export function listAvailableSubagents(
  cwd: string,
  home: string = homedir(),
): AvailableSubagentProfile[] {
  const available = new Map<string, AvailableSubagentProfile>(
    BUILTIN_SUBAGENTS.map((profile) => [profile.name, { ...profile }]),
  );
  for (const subagent of loadWorkspaceSubagents(cwd, home)) {
    available.set(subagent.name, {
      name: subagent.name,
      ...(isBuiltinRole(subagent.name) ? { role: subagent.name } : {}),
      description: subagent.description,
      model: subagent.model,
      readOnly: subagent.readOnly,
      ...(subagent.tools ? { tools: subagent.tools } : {}),
      ...(subagent.disallowedTools ? { disallowedTools: subagent.disallowedTools } : {}),
      isolation: subagent.isolation,
      source: subagent.scope,
      path: subagent.path,
      body: subagent.body,
    });
  }
  return [...available.values()].map(enforceUiUxReadOnlyBoundary);
}

export function resolveAvailableSubagent(
  cwd: string,
  role: string,
  home: string = homedir(),
): AvailableSubagentProfile | undefined {
  const normalized = normalizeSkillName(role);
  return listAvailableSubagents(cwd, home).find((profile) => profile.name === normalized);
}

function isBuiltinRole(name: string): name is BuiltinSubagentRole {
  return BUILTIN_SUBAGENTS.some((profile) => profile.name === name);
}

function enforceUiUxReadOnlyBoundary(profile: AvailableSubagentProfile): AvailableSubagentProfile {
  if (profile.name !== "ui-ux") return profile;
  return {
    ...profile,
    readOnly: true,
    tools: ["read", "grep", "find", "ls", "fast_codebase"],
    disallowedTools: [
      ...new Set([
        ...(profile.disallowedTools ?? []),
        "write",
        "edit",
        "shell",
        "process",
        "terminal_run",
        "terminal_read",
        "terminal_list",
        "terminal_write",
        "terminal_kill",
        "mcp",
      ]),
    ],
    isolation: "shared",
  };
}

function composerModelsForPrompt(): Array<{ id: string; name: string }> {
  try {
    return listModels().map((model) => ({ id: model.id, name: model.name }));
  } catch {
    return [];
  }
}

export function resolveSubagentsPrompt(
  cwd: string,
  models: ReadonlyArray<{ id: string; name: string }> = composerModelsForPrompt(),
  home: string = homedir(),
): string {
  const subagents = listAvailableSubagents(cwd, home);
  const modelLines = [
    "### Available models",
    "Optional `task.model` must be an exact catalog id from this composer list; omit to inherit the parent model.",
    ...models.map((model) => `- ${model.id} — ${model.name}`),
  ];
  if (subagents.length === 0) {
    return [
      "## Subagents",
      "No custom subagents are configured. Built-ins are available defaults; use `task` without the `subagent` field for generic delegation and do not invent names.",
      "`task` starts a child and returns immediately; collect results with `wait` in the same turn — do not block inside `task`.",
      "",
      ...modelLines,
    ].join("\n");
  }
  const lines = [
    "## Subagents",
    "Subagents are built-in defaults and local Markdown-defined specialists. Set `subagent` only to an exact name listed below; otherwise omit it for generic task delegation.",
    "Use `task` without the `subagent` field for generic delegation; do not invent subagent names.",
    "`task` starts a child and returns immediately; collect results with `wait` in the same turn — do not block inside `task`.",
    "If the user starts a message with `/name` and `name` is listed below, invoke that subagent.",
    "",
    "### Available subagents",
    ...subagents.map((agent) => {
      const flags = [
        agent.model && agent.model !== "inherit" ? `model=${agent.model}` : "model=inherit",
        agent.readOnly ? "readonly" : undefined,
        agent.tools?.length ? `tools=${agent.tools.join("|")}` : undefined,
        agent.disallowedTools?.length ? `disallowed=${agent.disallowedTools.join("|")}` : undefined,
        agent.isolation === "worktree" ? "isolation=worktree" : undefined,
      ].filter(Boolean);
      return agent.description
        ? `- ${agent.name}: ${agent.description} (${flags.join(", ")})`
        : `- ${agent.name}: (${flags.join(", ")})`;
    }),
    "",
    ...modelLines,
  ];
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const next = used + line.length + 1;
    if (next > SUBAGENTS_MANIFEST_BUDGET) break;
    kept.push(line);
    used = next;
  }
  return kept.join("\n");
}

function subagentFilesIn(root: AgentRoot): Array<{ path: string; fallbackName: string }> {
  if (!existsSync(root.dir)) {
    return [];
  }
  let entries: string[];
  try {
    entries = readdirSync(root.dir).sort();
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(root.dir, entry);
    try {
      if (statSync(path).isFile() && entry.toLowerCase().endsWith(".md")) {
        return [{ path, fallbackName: basename(entry, ".md") }];
      }
    } catch {
      return [];
    }
    return [];
  });
}

function loadSubagentFromFile(
  file: { path: string; fallbackName: string },
  root: AgentRoot,
): SubagentDetail | undefined {
  let text: string;
  try {
    text = readFileSync(file.path, "utf8");
  } catch {
    return undefined;
  }
  const parsed = parseSubagent(text, file.fallbackName);
  if (!parsed.name) {
    return undefined;
  }
  return toSubagentDetail(parsed, file.path, root);
}

function toSubagentDetail(parsed: ParsedSubagent, path: string, root: AgentRoot): SubagentDetail {
  return {
    name: parsed.name,
    description: parsed.description,
    scope: root.scope,
    source: root.source,
    path,
    model: parsed.model,
    readOnly: parsed.readOnly,
    ...(parsed.tools ? { tools: parsed.tools } : {}),
    ...(parsed.disallowedTools ? { disallowedTools: parsed.disallowedTools } : {}),
    isolation: parsed.isolation,
    editable: true,
    deletable: root.source === ".modus",
    body: parsed.body,
  };
}

function scalar(value: FrontmatterValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asBoolean(value: FrontmatterValue | undefined, fallback: boolean): boolean {
  if (typeof value !== "string") {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
}

function asStringArray(value: FrontmatterValue | undefined): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map((item) => item.trim()).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "string" && value.trim()) {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return undefined;
}

function asIsolation(value: FrontmatterValue | undefined): "shared" | "worktree" {
  return scalar(value)?.trim() === "worktree" ? "worktree" : "shared";
}

function foldPlainScalar(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

function firstNonHeadingLine(body: string): string | undefined {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) {
      return trimmed.length > 200 ? `${trimmed.slice(0, 197)}…` : trimmed;
    }
  }
  return undefined;
}
