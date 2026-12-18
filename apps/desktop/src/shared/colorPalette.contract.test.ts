import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COLOR_PALETTE, HORIZONTE } from "./color-palette";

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

  it("keeps the Horizonte renderer palette aligned with the native shell", () => {
    const css = readFileSync(
      join(__dirname, "../renderer/src/styles/tokens-new.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const dark = css.slice(
      css.indexOf(':root[data-ui="new"] {'),
      css.indexOf(':root[data-ui="new"][data-theme="light"]'),
    );
    const light = css.slice(css.indexOf(':root[data-ui="new"][data-theme="light"]'));

    for (const [cssBlock, theme] of [
      [dark, HORIZONTE.dark],
      [light, HORIZONTE.light],
    ] as const) {
      for (const [name, color] of Object.entries(theme)) {
        expect(token(cssBlock, `--color-${name}`)).toBe(color);
      }
      expect(token(cssBlock, "--color-elevated")).toBe(theme.surface);
    }
  });
});
