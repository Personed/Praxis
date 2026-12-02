import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("./HomeStage.css", import.meta.url), "utf8");

it("keeps a 44px navigation hit area", () => {
  const navigation = css.match(/\.home-stage-sidebar\s*\{([^}]+)\}/)?.[1];
  expect(navigation).toContain("width: 44px");
  expect(navigation).toContain("height: 44px");
});

it("lays the backdrop behind both rows and keeps the composer row on top", () => {
  const app = readFileSync(new URL("../../app/App.tsx", import.meta.url), "utf8");
  expect(app).toContain('isHomeStage && "home-stage-app-layout"');
  expect(app).not.toMatch(/doom/i);
  expect(css).toContain("grid-template-rows: minmax(0, 1fr) max-content");
  expect(css).toContain("grid-row: 1 / -1");
  expect(css).toContain("grid-row: 2");
  expect(css).toMatch(
    /\.home-stage-app-layout > \[data-shell-layer="main-surface"\][^}]*z-index: 2/s,
  );
  expect(app).toContain(
    "home-stage-layout pointer-events-none flex min-h-0 flex-1 flex-col justify-end overflow-visible",
  );
  expect(app).toContain('? "pointer-events-none overflow-visible"');
});

it("follows the theme tokens instead of fixed dark chrome", () => {
  const navigation = css.match(/\.home-stage-sidebar\s*\{([^}]+)\}/)?.[1] ?? "";
  expect(navigation).toContain("var(--color-fg)");
  expect(navigation).toContain("var(--color-surface)");
  expect(css).toContain('[data-theme-tone="light"]');
});

it("uses overlay opacity for the Home composer over the animated field", () => {
  expect(css).toMatch(
    /:root\[data-native-glass="true"\]\[data-transparency="full"\] \.home-stage-app-layout\s*\{[^}]*--surface-chat:[^;]*var\(--glass-alpha-overlay\)/s,
  );
});

it("keeps prompt popups above the composer surface", () => {
  const promptCss = readFileSync(
    new URL("../../components/ui/react-bits/PromptBar.css", import.meta.url),
    "utf8",
  );
  expect(promptCss).toMatch(/\.prompt-bar__menu\s*\{[^}]*z-index: 20/s);
});
