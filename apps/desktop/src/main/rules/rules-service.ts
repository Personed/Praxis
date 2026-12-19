import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type {
  RuleFileInfo,
  RuleMode,
  RuleSource,
  WorkspaceAgentsState,
} from "../../shared/contracts";

/**
 * Project rules (M0) — Cursor-compatible automatic instructions.
 *
 * Detected sources, in precedence order:
 *   - AGENTS.md / CLAUDE.md at the workspace root (always applied)
 *   - .cursorrules (legacy, always applied)
 *   - .cursor/rules/**.mdc with frontmatter (`alwaysApply`, `globs`,
 *     `description`) — always rules ride the system prompt; glob and
 *     description-scoped rules are injected per turn when they match; manual
 *     rules remain available through the manual `@rules` context attachment.
 *
 * Always-apply rules are injected into the session system prompt at session
 * assembly (create + resume), so they never bloat per-turn context.
 */

/** Starter AGENTS.md shown in Settings so every workspace can edit rules immediately. */
export const EXAMPLE_AGENTS_MD = `# Project rules

## Goal
Help ship clear, reviewable changes for this repository.

## Style
- Prefer small, focused diffs over broad rewrites.
- Match existing naming, file layout, and comment tone.
- Keep explanations short; put detail in code or tests when needed.

## Do
- Run the project's usual checks before claiming work is done.
- Ask before destructive git or deploy actions.
- Leave TODOs only when the follow-up is concrete.

## Don't
- Commit secrets, credentials, or generated noise.
- Refactor unrelated files while fixing a bug.
- Invent APIs or config keys that are not in the repo.
`;

/** Per-file cap so one runaway rule can't eat the context window. */
const MAX_RULE_BYTES = 24 * 1024;
/** Total cap across all injected rules. */
export const RULES_MAX_TOTAL_BYTES = 64 * 1024;
const MAX_RULE_FILES = 50;

export const SCOPED_RULES_MAX_TOTAL_BYTES = 16 * 1024;

function utf8Cap(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return `${Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8")}\n…(rule truncated)`;
}

function globPatterns(value: string): string[] {
  const patterns: string[] = [];
  let current = "";
  let braceDepth = 0;
  for (const char of value) {
    if (char === "{") braceDepth += 1;
    if (char === "}") braceDepth = Math.max(0, braceDepth - 1);
    if ((char === "," || char === "\n") && braceDepth === 0) {
      if (current.trim()) patterns.push(current.trim().replace(/^["']|["']$/g, ""));
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) patterns.push(current.trim().replace(/^["']|["']$/g, ""));
  return patterns;
}

function globRegExp(pattern: string): RegExp | undefined {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) return undefined;
  let out = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        if (normalized[index + 2] === "/") {
          out += "(?:.*/)?";
          index += 2;
        } else {
          out += ".*";
          index += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += normalized.charAt(index).replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  try {
    return new RegExp(`^${out}$`, "i");
  } catch {
    return undefined;
  }
}

function expandBracePatterns(pattern: string, limit = 32): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match || limit <= 0) return [pattern];
  const alternatives = (match[1] ?? "").split(",").map((item) => item.trim());
  if (alternatives.length < 2) return [pattern];
  const expanded: string[] = [];
  for (const alternative of alternatives) {
    for (const suffix of expandBracePatterns(pattern.slice(match.index + match[0].length), limit)) {
      expanded.push(pattern.slice(0, match.index) + alternative + suffix);
      if (expanded.length >= limit) return expanded;
    }
  }
  return expanded;
}

export function ruleGlobMatches(patterns: string, workspaceRelativePath: string): boolean {
  const path = workspaceRelativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  return globPatterns(patterns).some((pattern) => {
    const portable = pattern.includes("/") ? pattern : `**/${pattern}`;
    return expandBracePatterns(portable).some((expanded) => globRegExp(expanded)?.test(path));
  });
}

function meaningfulTerms(value: string): Set<string> {
  return new Set(
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}_-]{3,}/gu)
      ?.filter(
        (term) =>
          !new Set([
            "the",
            "and",
            "for",
            "with",
            "when",
            "use",
            "this",
            "that",
            "para",
            "com",
            "uma",
            "quando",
            "usar",
          ]).has(term),
      ) ?? [],
  );
}

export function intelligentRuleApplies(description: string, query: string): boolean {
  const ruleTerms = meaningfulTerms(description);
  const queryTerms = meaningfulTerms(query);
  const overlap = [...ruleTerms].filter((term) => queryTerms.has(term));
  return overlap.length >= 2 || overlap.some((term) => term.length >= 8);
}

/** Path-like workspace references in a user request, including files that do not exist yet. */
export function workspaceFileMentions(
  cwd: string,
  query: string,
  options: { relativeOnly?: boolean } = {},
): string[] {
  const mentions = new Set<string>();
  const pattern =
    /(?:^|[\s`"'(])((?:\.?\/)?(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.-]+|[\p{L}\p{N}_.-]+\.[A-Za-z0-9]{1,12})/gu;
  // Preserve the rule-scoping grammar. Only memory lookup accepts quoted paths with spaces
  // and dynamic route segments. A quoted span is consumed whole, even when it is rejected.
  const memoryPattern =
    /(?:^|[\s(])(?:([`"'])([^\r\n`"']+)\1|((?:\.\/)?[\p{L}\p{N}_.[\]$@-]+(?:\/[\p{L}\p{N}_.[\]$@-]+)*))/gu;
  for (const match of query.matchAll(options.relativeOnly ? memoryPattern : pattern)) {
    const candidate = options.relativeOnly ? (match[2] ?? match[3]) : match[1];
    const raw = (candidate ?? "").replace(/[),.;:]+$/, "").replace(/\\/g, "/");
    if (!raw || raw.includes("://") || raw.startsWith("..")) continue;
    if (options.relativeOnly && raw.startsWith("/")) continue;
    const normalized = raw.replace(/^\.\//, "").replace(/^\/+/, "");
    if (!normalized || normalized.split("/").some((part) => part === "..")) continue;
    if (options.relativeOnly) {
      if (normalized.includes(":") || /^v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/iu.test(normalized))
        continue;
      if (!normalized.includes("/") && !/^.+\.[a-z0-9]{1,12}$/iu.test(normalized)) continue;
    }
    const absolute = resolve(cwd, normalized);
    if (!absolute.startsWith(resolve(cwd))) continue;
    mentions.add(normalized);
    if (mentions.size >= 32) break;
  }
  return [...mentions];
}

type ScopedRulesOptions = {
  filePaths?: readonly string[];
  query?: string;
  maxTotalBytes?: number;
  excludedPaths?: readonly string[];
};

function readRuleBody(rule: RuleFileInfo): string {
  let body: string;
  try {
    body = readFileSync(rule.path, "utf8");
  } catch {
    return "";
  }
  if (rule.source === "cursor-rule") {
    body = parseMdcFrontmatter(body).body;
  }
  return utf8Cap(body.trim(), MAX_RULE_BYTES);
}

function renderRulesPrompt(
  sections: Array<{ relPath: string; body: string }>,
  maxTotalBytes: number,
  intro: string,
): string | undefined {
  const kept: string[] = [];
  for (const section of sections) {
    kept.push(`<rule source="${section.relPath}">\n${section.body}\n</rule>`);
    const candidate = `<project_rules>\n${intro}\n${kept.join("\n\n")}\n</project_rules>`;
    if (Buffer.byteLength(candidate, "utf8") <= maxTotalBytes) continue;
    kept.pop();
    break;
  }
  if (kept.length === 0) return undefined;
  return `<project_rules>\n${intro}\n${kept.join("\n\n")}\n</project_rules>`;
}

function dedupedRuleSections(rules: RuleFileInfo[]): Array<{ relPath: string; body: string }> {
  const seenBodies = new Set<string>();
  const seenPaths = new Set<string>();
  const sections: Array<{ relPath: string; body: string }> = [];
  for (const rule of rules) {
    const pathKey = resolve(rule.path);
    if (seenPaths.has(pathKey)) continue;
    seenPaths.add(pathKey);
    const body = readRuleBody(rule);
    if (!body || seenBodies.has(body)) continue;
    seenBodies.add(body);
    sections.push({ relPath: rule.relPath, body });
  }
  return sections;
}

type ParsedFrontmatter = {
  data: Record<string, string>;
  body: string;
};

/** Minimal .mdc frontmatter parser (string/boolean scalars only). Exported for tests. */
export function parseMdcFrontmatter(text: string): ParsedFrontmatter {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { data: {}, body: text };
  }
  const data: Record<string, string> = {};
  let pendingKey = "";
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && pendingKey) {
      const value = (listItem[1] ?? "").trim().replace(/^["']|["']$/g, "");
      data[pendingKey] = data[pendingKey] ? `${data[pendingKey]},${value}` : value;
      continue;
    }
    const separator = line.indexOf(":");
    if (separator <= 0) {
      pendingKey = "";
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key) {
      data[key] = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
      pendingKey = value ? "" : key;
    }
  }
  return { data, body: text.slice(match[0].length) };
}

function ruleModeFor(data: Record<string, string>): RuleMode {
  if ((data.alwaysApply ?? "").toLowerCase() === "true") {
    return "always";
  }
  if (data.globs?.trim()) {
    return "glob";
  }
  if (data.description?.trim()) {
    return "intelligent";
  }
  return "manual";
}

function safeStatSize(path: string): number | undefined {
  try {
    const info = statSync(path);
    return info.isFile() ? info.size : undefined;
  } catch {
    return undefined;
  }
}

function collectMdcFiles(dir: string, depth = 0): string[] {
  if (depth > 3) {
    return [];
  }
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const name = String(entry.name);
    const path = join(dir, name);
    if (entry.isDirectory()) {
      files.push(...collectMdcFiles(path, depth + 1));
    } else if (entry.isFile() && name.endsWith(".mdc")) {
      files.push(path);
    }
  }
  return files.sort();
}

/** Every detected rule file with its apply mode — powers the Settings panel. */
export function listRuleFiles(cwd: string): RuleFileInfo[] {
  const rules: RuleFileInfo[] = [];

  const plain: Array<{ name: string; source: RuleSource }> = [
    { name: "AGENTS.md", source: "agents-md" },
    { name: "CLAUDE.md", source: "claude-md" },
    { name: ".cursorrules", source: "cursorrules" },
  ];
  for (const { name, source } of plain) {
    const path = join(cwd, name);
    const size = safeStatSize(path);
    if (size !== undefined) {
      rules.push({ path, relPath: name, source, mode: "always", size });
    }
  }

  for (const path of collectMdcFiles(join(cwd, ".cursor", "rules")).slice(0, MAX_RULE_FILES)) {
    const size = safeStatSize(path);
    if (size === undefined) {
      continue;
    }
    let data: Record<string, string> = {};
    try {
      ({ data } = parseMdcFrontmatter(readFileSync(path, "utf8")));
    } catch {
      // Unreadable rule files still show up in the list as manual.
    }
    const entry: RuleFileInfo = {
      path,
      relPath: relative(cwd, path).replaceAll("\\", "/"),
      source: "cursor-rule",
      mode: ruleModeFor(data),
      size,
    };
    if (data.description?.trim()) {
      entry.description = data.description.trim();
    }
    if (data.globs?.trim()) {
      entry.globs = data.globs.trim();
    }
    rules.push(entry);
  }

  return rules;
}

/** Workspace-root AGENTS.md for the Settings editor (seeds an example when missing). */
export function getWorkspaceAgents(cwd: string): WorkspaceAgentsState {
  const path = join(cwd, "AGENTS.md");
  const exists = safeStatSize(path) !== undefined;
  let content = "";
  if (exists) {
    try {
      content = readFileSync(path, "utf8");
    } catch {
      content = "";
    }
  }
  return {
    path,
    relPath: "AGENTS.md",
    exists,
    content,
    example: EXAMPLE_AGENTS_MD,
  };
}

/** Create or overwrite workspace AGENTS.md from Settings. */
export function saveWorkspaceAgents(cwd: string, content: string): WorkspaceAgentsState {
  const path = join(cwd, "AGENTS.md");
  writeFileSync(path, content, "utf8");
  return getWorkspaceAgents(cwd);
}

/**
 * The system-prompt block of always-applied rules, or undefined when the
 * workspace defines none. Re-read at every session create/resume.
 */
export function resolveAlwaysRulesPrompt(
  cwd: string,
  maxTotalBytes = RULES_MAX_TOTAL_BYTES,
  excludedPaths: readonly string[] = [],
  excludedBodies: readonly string[] = [],
): string | undefined {
  const excludedRulePaths = new Set(excludedPaths.map((path) => resolve(path)));
  const excludedRuleBodies = new Set(
    excludedBodies.map((body) => utf8Cap(body.trim(), MAX_RULE_BYTES)),
  );
  const rules = listRuleFiles(cwd).filter(
    (rule) => rule.mode === "always" && !excludedRulePaths.has(resolve(rule.path)),
  );
  return renderRulesPrompt(
    dedupedRuleSections(rules).filter((section) => !excludedRuleBodies.has(section.body)),
    maxTotalBytes,
    "The user has provided the following project instructions. Always follow them.",
  );
}

/** Turn-scoped Cursor rules: glob rules matching active files and description rules relevant to the request. */
export function resolveScopedRulesPrompt(
  cwd: string,
  options: ScopedRulesOptions = {},
): string | undefined {
  const excludedRulePaths = new Set((options.excludedPaths ?? []).map((path) => resolve(path)));
  const relativeFiles = new Set(
    (options.filePaths ?? [])
      .map((path) => relative(cwd, resolve(cwd, path)).replaceAll("\\", "/"))
      .filter((path) => path && !path.startsWith("..")),
  );
  const rules = listRuleFiles(cwd).filter((rule) => {
    if (excludedRulePaths.has(resolve(rule.path))) return false;
    if (rule.mode === "glob") {
      return [...relativeFiles].some((path) => ruleGlobMatches(rule.globs ?? "", path));
    }
    if (rule.mode === "intelligent") {
      return options.query ? intelligentRuleApplies(rule.description ?? "", options.query) : false;
    }
    return false;
  });
  return renderRulesPrompt(
    dedupedRuleSections(rules),
    options.maxTotalBytes ?? SCOPED_RULES_MAX_TOTAL_BYTES,
    "The following scoped project instructions apply to this turn. Follow them together with the always-applied project rules.",
  );
}

/** Manual `@rules` attachment content, canonicalized and deduplicated like injected rules. */
export function resolveManualRulesContext(cwd: string, maxTotalBytes = 60 * 1024): string {
  const sections = dedupedRuleSections(listRuleFiles(cwd).filter((rule) => rule.mode !== "always"));
  const rendered = renderRulesPrompt(
    sections,
    maxTotalBytes,
    "Project rule files attached by the user.",
  );
  return rendered ?? "";
}
