import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const promptBar = read("./PromptBar.css");
const doomHome = read("../../../features/doom/DoomHome.css");

function declarations(css: string, selector: RegExp): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? "").split(",").map((part) => part.trim());
    if (selectors.some((part) => selector.test(part))) blocks.push(match[2] ?? "");
  }
  return blocks;
}

// Composer `/` and `@` menus render inside the prompt bar and escape it upward; on the
// DOOM home they must stay above the game stage (regression of #534 / #544).
describe("prompt bar menu layering", () => {
  it("never clips or flattens the containers that host the composer menus", () => {
    const hosts = /^(?:\.modus-prompt-bar|\.prompt-bar|\.prompt-bar__field|\.prompt-bar__bar)$/;
    const blocks = declarations(promptBar, hosts);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:hidden|clip|auto|scroll)/);
      expect(block).not.toMatch(/\bcontain\s*:/);
      expect(block).not.toMatch(/z-index\s*:\s*-/);
    }
  });

  it("keeps the composer surface stacked above the DOOM stage", () => {
    const surface = declarations(doomHome, /\[data-shell-layer="main-surface"\]$/).join("\n");
    const stage = declarations(doomHome, /^\.doom-home-layer$/).join("\n");
    expect(surface).toMatch(/z-index:\s*2\b/);
    expect(stage).toMatch(/z-index:\s*0\b/);
  });
});
