import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("portals composer popup menus outside clipped home surfaces", () => {
  for (const file of ["ContextMentionMenu.tsx", "SlashMenu.tsx"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    expect(source).toContain("createPortal");
    expect(source).toContain("document.body");
    expect(source).not.toContain("bottom-full");
  }

  const positioning = readFileSync(new URL("./useAnchoredPopupStyle.ts", import.meta.url), "utf8");
  expect(positioning).toContain('position: "fixed"');
  expect(positioning).toContain("zIndex: 80");
});
