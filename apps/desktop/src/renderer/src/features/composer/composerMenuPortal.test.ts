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

it("marks portalled menus as composer popups and dismisses them on outside pointer down", () => {
  const mention = readFileSync(new URL("./ContextMentionMenu.tsx", import.meta.url), "utf8");
  const slash = readFileSync(new URL("./SlashMenu.tsx", import.meta.url), "utf8");
  const composer = readFileSync(new URL("./Composer.tsx", import.meta.url), "utf8");

  expect(mention).toContain('data-composer-popup=""');
  expect(slash).toContain('data-composer-popup=""');
  expect(composer).toContain('document.addEventListener("pointerdown", dismiss, true)');
  expect(composer).toContain('target.closest("[data-composer-popup]")');
  expect(composer).toContain('window.addEventListener("blur", dismissToIframe)');
  expect(composer).toContain("document.activeElement instanceof HTMLIFrameElement");
});
