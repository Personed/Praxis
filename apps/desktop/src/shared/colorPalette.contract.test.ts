import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COLOR_PALETTE } from "./color-palette";

type Case = {
  family: keyof typeof COLOR_PALETTE;
  step: keyof (typeof COLOR_PALETTE)["paper"];
  expected: string;
};

const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/color-palette.cases.json"), "utf8"),
) as { cases: Case[] };

function token(body: string, name: string): string {
  const value = body.match(new RegExp(`(?:^|[;{\\s])${name}:\\s*([^;]+);`))?.[1]?.trim();
  if (!value) throw new Error(`${name} missing`);
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : value;
}

describe("color palette shared contract", () => {
  it("matches every Rust fixture case", () => {
    expect(fixture.cases).toHaveLength(30);
    for (const testCase of fixture.cases) {
      expect(COLOR_PALETTE[testCase.family][testCase.step]).toBe(testCase.expected);
    }
  });

  it("uses the canonical scales for the new-look semantic tokens", () => {
    const css = readFileSync(
      join(__dirname, "../renderer/src/styles/tokens-new.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const dark = css.slice(
      css.indexOf(':root[data-ui="new"] {'),
      css.indexOf(':root[data-ui="new"][data-theme="light"]'),
    );
    const light = css.slice(css.indexOf(':root[data-ui="new"][data-theme="light"]'));

    expect(token(dark, "--color-canvas")).toBe(COLOR_PALETTE.graphite[900]);
    expect(token(dark, "--color-panel")).toBe(COLOR_PALETTE.paper[900]);
    expect(token(dark, "--color-surface")).toBe("#292825");
    expect(token(dark, "--color-elevated")).toBe(COLOR_PALETTE.paper[900]);
    expect(token(dark, "--color-fg")).toBe(COLOR_PALETTE.paper[50]);
    expect(token(dark, "--color-accent")).toBe(COLOR_PALETTE.coral[500]);

    expect(token(light, "--color-canvas")).toBe(COLOR_PALETTE.paper[50]);
    expect(token(light, "--color-panel")).toBe(COLOR_PALETTE.paper[100]);
    expect(token(light, "--color-surface")).toBe(COLOR_PALETTE.graphite[50]);
    expect(token(light, "--color-fg")).toBe(COLOR_PALETTE.graphite[900]);
    expect(token(light, "--color-link")).toBe(COLOR_PALETTE.coral[600]);
  });
});
