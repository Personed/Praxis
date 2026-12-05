import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EXAMPLE_AGENTS_MD,
  getWorkspaceAgents,
  intelligentRuleApplies,
  listRuleFiles,
  parseMdcFrontmatter,
  RULES_MAX_TOTAL_BYTES,
  resolveAlwaysRulesPrompt,
  resolveScopedRulesPrompt,
  ruleGlobMatches,
  saveWorkspaceAgents,
  workspaceFileMentions,
} from "./rules-service";

describe("parseMdcFrontmatter", () => {
  it("parses scalar keys and returns the body", () => {
    const { data, body } = parseMdcFrontmatter(
      "---\nalwaysApply: true\ndescription: Test rule\n---\nFollow these steps.",
    );
    expect(data.alwaysApply).toBe("true");
    expect(data.description).toBe("Test rule");
    expect(body).toBe("Follow these steps.");
  });

  it("treats a document with no frontmatter as pure body", () => {
    const { data, body } = parseMdcFrontmatter("# Title\n\nbody");
    expect(data).toEqual({});
    expect(body).toBe("# Title\n\nbody");
  });
});

describe("listRuleFiles", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "modus-rules-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("detects root markdown rules and .mdc modes", () => {
    writeFileSync(join(root, "AGENTS.md"), "# Agent rules");
    mkdirSync(join(root, ".cursor", "rules"), { recursive: true });
    writeFileSync(
      join(root, ".cursor", "rules", "always.mdc"),
      "---\nalwaysApply: true\n---\nAlways body.",
    );
    writeFileSync(
      join(root, ".cursor", "rules", "glob.mdc"),
      '---\nglobs: "**/*.ts"\n---\nGlob body.',
    );

    const rules = listRuleFiles(root);
    expect(rules.map((rule) => rule.relPath)).toEqual(
      expect.arrayContaining(["AGENTS.md", ".cursor/rules/always.mdc", ".cursor/rules/glob.mdc"]),
    );
    expect(rules.find((rule) => rule.relPath === "AGENTS.md")?.mode).toBe("always");
    expect(rules.find((rule) => rule.relPath.endsWith("always.mdc"))?.mode).toBe("always");
    expect(rules.find((rule) => rule.relPath.endsWith("glob.mdc"))?.mode).toBe("glob");
  });
});

describe("resolveAlwaysRulesPrompt", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "modus-rules-prompt-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("wraps always-applied rules in a project_rules block", () => {
    writeFileSync(join(root, "AGENTS.md"), "Use TypeScript strictly.");
    const prompt = resolveAlwaysRulesPrompt(root);
    expect(prompt).toContain("<project_rules>");
    expect(prompt).toContain('<rule source="AGENTS.md">');
    expect(prompt).toContain("Use TypeScript strictly.");
  });

  it("returns undefined when no always rules exist", () => {
    mkdirSync(join(root, ".cursor", "rules"), { recursive: true });
    writeFileSync(
      join(root, ".cursor", "rules", "manual.mdc"),
      "---\ndescription: Manual only\n---\nBody.",
    );
    expect(resolveAlwaysRulesPrompt(root)).toBeUndefined();
  });
});

describe("workspace AGENTS.md editor", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "modus-agents-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("seeds an example when AGENTS.md is missing", () => {
    const state = getWorkspaceAgents(root);
    expect(state.exists).toBe(false);
    expect(state.content).toBe("");
    expect(state.example).toBe(EXAMPLE_AGENTS_MD);
    expect(state.example).toContain("# Project rules");
  });

  it("saves and reloads AGENTS.md content", () => {
    const saved = saveWorkspaceAgents(root, EXAMPLE_AGENTS_MD);
    expect(saved.exists).toBe(true);
    expect(saved.content).toBe(EXAMPLE_AGENTS_MD);
    expect(getWorkspaceAgents(root).content).toBe(EXAMPLE_AGENTS_MD);
    expect(listRuleFiles(root).some((rule) => rule.relPath === "AGENTS.md")).toBe(true);
  });
});

describe("scoped and budgeted rules", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "modus-scoped-rules-"));
    mkdirSync(join(root, ".cursor", "rules"), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("applies glob rules only when an active file matches", () => {
    writeFileSync(
      join(root, ".cursor", "rules", "typescript.mdc"),
      '---\nglobs: "**/*.ts, **/*.tsx"\n---\nTypeScript scoped rule.',
    );

    const matching = resolveScopedRulesPrompt(root, {
      filePaths: [join(root, "src", "app.ts")],
    });
    const nonMatching = resolveScopedRulesPrompt(root, {
      filePaths: [join(root, "src", "app.py")],
    });

    expect(matching).toContain("TypeScript scoped rule.");
    expect(nonMatching).toBeUndefined();
    expect(ruleGlobMatches("**/*.ts", "src/app.ts")).toBe(true);
    expect(ruleGlobMatches("**/*.ts", "app.ts")).toBe(true);
  });

  it("applies intelligent rules by deterministic PT-BR/EN description overlap", () => {
    writeFileSync(
      join(root, ".cursor", "rules", "migration.mdc"),
      "---\ndescription: revisar migrações de banco\n---\nMigration scoped rule.",
    );

    expect(
      resolveScopedRulesPrompt(root, { query: "por favor revisar migrações no banco" }),
    ).toContain("Migration scoped rule.");
    expect(resolveScopedRulesPrompt(root, { query: "write a readme" })).toBeUndefined();
    expect(intelligentRuleApplies("database migration safety", "review database migration")).toBe(
      true,
    );
  });

  it("supports portable brace and basename globs plus YAML glob lists", () => {
    expect(ruleGlobMatches("*.{ts,tsx}", "src/components/app.tsx")).toBe(true);
    expect(ruleGlobMatches("*.ts", "src/nested/file.ts")).toBe(true);
    writeFileSync(
      join(root, ".cursor", "rules", "list.mdc"),
      ["---", "globs:", '  - "**/*.ts"', '  - "**/*.tsx"', "---", "List glob rule."].join("\n"),
      "utf8",
    );
    expect(
      resolveScopedRulesPrompt(root, { filePaths: ["src/component.tsx"], query: "edita" }),
    ).toContain("List glob rule.");
  });

  it("extracts path-like file mentions, including files that do not exist yet", () => {
    expect(
      workspaceFileMentions(root, "edita src/new-file.ts e ./docs/guia.md, por favor"),
    ).toEqual(expect.arrayContaining(["src/new-file.ts", "docs/guia.md"]));
    expect(workspaceFileMentions(root, "edita ../outside.ts ou https://example.com/a.ts")).toEqual(
      [],
    );
  });

  it("deduplicates an alternate rule file whose body Pi already injected", () => {
    writeFileSync(join(root, "AGENTS.md"), "shared body", "utf8");
    writeFileSync(join(root, "CLAUDE.md"), "shared body", "utf8");
    expect(
      resolveAlwaysRulesPrompt(
        root,
        RULES_MAX_TOTAL_BYTES,
        [join(root, "AGENTS.md")],
        ["shared body"],
      ),
    ).toBeUndefined();
  });

  it("deduplicates identical rule bodies and respects the total byte budget", () => {
    writeFileSync(join(root, "AGENTS.md"), "Same project rule.");
    writeFileSync(join(root, "CLAUDE.md"), "Same project rule.");

    const prompt = resolveAlwaysRulesPrompt(root);
    expect(prompt?.match(/Same project rule\./g)).toHaveLength(1);
    expect(resolveAlwaysRulesPrompt(root, 20)).toBeUndefined();
    expect(Buffer.byteLength(prompt ?? "", "utf8")).toBeLessThanOrEqual(64 * 1024);
  });
});
