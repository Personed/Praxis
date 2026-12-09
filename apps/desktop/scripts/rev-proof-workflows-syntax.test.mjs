import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const workflowsDir = new URL("../../../.github/workflows/", import.meta.url).pathname;

const REV_WORKFLOWS = readdirSync(workflowsDir).filter(
  (name) =>
    (name.startsWith("rev") && name.endsWith(".yml")) ||
    name === "review-smoke-proof.yml" ||
    name === "review-smoke-image-build.yml",
);

/**
 * Extracts every multi-line `run:` block (block scalar `|` or folded `>`)
 * from a workflow file, as indented raw text. GitHub expressions are replaced
 * with a bash-safe placeholder before syntax validation.
 */
function extractRunBlocks(yamlText) {
  const lines = yamlText.split("\n");
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)run:\s*([|>])\s*$/);
    if (!match) continue;
    const scalar = match[2];
    const indent = match[1].length;
    const body = [];
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (line.trim() !== "" && line.search(/\S/) <= indent) break;
      body.push(line);
    }
    // Block scalars `|` preserve newlines; folded scalars `>` collapse single
    // newlines into spaces — validate exactly what bash will receive.
    const stripped = body.map((line) => line.trimEnd());
    const rendered =
      scalar === ">"
        ? stripped
            .map((line) => line.trim())
            .filter((line) => line !== "")
            .join(" ")
        : stripped.join("\n");
    blocks.push({ scalar, script: rendered.replace(/\$\{\{[^}]*\}\}/g, "GH_EXPR") });
  }
  return blocks;
}

describe("REV proof workflow bash syntax", () => {
  it("covers the dispatch lanes", () => {
    expect(REV_WORKFLOWS).toContain("rev017-evaluation-proof.yml");
    expect(REV_WORKFLOWS).toContain("rev-e2e-proof.yml");
    expect(REV_WORKFLOWS).toContain("rev-evidence-image-build.yml");
    expect(REV_WORKFLOWS).toContain("review-smoke-proof.yml");
    expect(REV_WORKFLOWS).toContain("review-smoke-image-build.yml");
  });

  it.each(REV_WORKFLOWS)("%s: every multi-line run block parses with bash -n", (name) => {
    const text = readFileSync(join(workflowsDir, name), "utf8");
    const blocks = extractRunBlocks(text);
    for (const [blockIndex, block] of blocks.entries()) {
      let error = null;
      try {
        execFileSync("bash", ["-n"], { input: block.script, stdio: ["pipe", "ignore", "pipe"] });
      } catch (failure) {
        error = failure;
      }
      expect(
        error,
        `block ${blockIndex} (${block.scalar}) of ${name}: ${String(error?.stderr ?? "")}`,
      ).toBeNull();
    }
  });

  it.each(REV_WORKFLOWS)("%s: if/then conditionals use block scalars, never folded", (name) => {
    const text = readFileSync(join(workflowsDir, name), "utf8");
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (!/^\s*run:\s*>\s*$/.test(lines[index])) continue;
      // folded scalars collapse newlines — any shell keyword requiring line
      // structure (if/then/fi, for/do/done, case) breaks or silently rewrites
      const indent = lines[index].search(/\S/);
      const body = [];
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const line = lines[cursor];
        if (line.trim() !== "" && line.search(/\S/) <= indent) break;
        body.push(line);
      }
      expect(
        body.join("\n"),
        `folded run block in ${name} must not contain shell control keywords`,
      ).not.toMatch(/^\s*(if|for|while|case)\s/m);
    }
  });
});
