import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  buildColorRamp,
  clamp01,
  DEFAULT_HORIZON,
  type GlyphOptions,
  glyphIndex,
  HOME_ASCII_GLYPHS,
  HOME_ASCII_PALETTES,
  HOME_ASCII_SCALE,
  type HorizonParams,
  hash2,
  horizonLight,
  LIGHT_CUTOFF,
  oklabToRgb,
  parseHexColor,
  type Rgb,
  RIPPLE_LIFE,
  type Ripple,
  rgbToOklab,
  rippleStrength,
  scrambledGlyph,
  smoothstep,
  type TrailPoint,
  trailStrength,
  valueNoise,
} from "./asciiField";

type Case = { name: string; op: string; input: Record<string, unknown>; expected: unknown };
type Fixture = { floatTolerance: number; cases: Case[] };

const num = (value: unknown) => (value === "NaN" ? Number.NaN : (value as number));

function run(op: string, input: Record<string, unknown>): unknown {
  switch (op) {
    case "constants":
      return {
        scale: HOME_ASCII_SCALE,
        palettes: HOME_ASCII_PALETTES,
        glyphs: HOME_ASCII_GLYPHS,
        lightCutoff: LIGHT_CUTOFF,
        rippleLife: RIPPLE_LIFE,
        defaultHorizon: DEFAULT_HORIZON,
      };
    case "clamp01":
      return clamp01(num(input.value));
    case "smoothstep":
      return smoothstep(num(input.edge0), num(input.edge1), num(input.value));
    case "hash2":
      return hash2(num(input.x), num(input.y), num(input.seed));
    case "valueNoise":
      return valueNoise(num(input.x), num(input.y), num(input.seed));
    case "parseHexColor":
      return parseHexColor(input.value as string);
    case "rgbToOklab":
      return rgbToOklab(input.rgb as Rgb);
    case "oklabToRgb":
      return oklabToRgb(input.lab as [number, number, number]);
    case "oklabRoundTrip":
      return oklabToRgb(rgbToOklab(input.rgb as Rgb));
    case "buildColorRamp":
      return buildColorRamp(input.stops as string[], num(input.steps));
    case "horizonLight": {
      const params = input.params as HorizonParams;
      const vs = input.vs as number[];
      return (input.us as number[]).flatMap((u) => vs.map((v) => horizonLight(u, v, params)));
    }
    case "glyphIndex": {
      const options = input.options as GlyphOptions;
      const cells = input.cells as Array<[number, number]>;
      return (input.ticks as number[]).flatMap((tick) =>
        (input.lights as number[]).flatMap((light) =>
          cells.map(([col, row]) => glyphIndex(light, col, row, tick, options)),
        ),
      );
    }
    case "scrambledGlyph":
      return (input.cells as Array<[number, number, number, number]>).map(
        ([col, row, frame, count]) => scrambledGlyph(col, row, frame, count),
      );
    case "trailStrength":
      return trailStrength(
        num(input.x),
        num(input.y),
        input.trail as TrailPoint[],
        num(input.radius),
      );
    case "rippleStrength":
      return rippleStrength(num(input.x), num(input.y), input.ripples as Ripple[]);
    default:
      throw new Error(`unknown op ${op}`);
  }
}

function expectClose(actual: unknown, expected: unknown, tolerance: number, path: string) {
  if (typeof expected === "number" && !Number.isInteger(expected)) {
    expect(typeof actual, path).toBe("number");
    expect(Math.abs((actual as number) - expected), path).toBeLessThanOrEqual(tolerance);
  } else if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, path).toBe(expected.length);
    expected.forEach((item, i) => {
      expectClose((actual as unknown[])[i], item, tolerance, `${path}[${i}]`);
    });
  } else if (expected !== null && typeof expected === "object") {
    const record = actual as Record<string, unknown>;
    expect(Object.keys(record), path).toEqual(Object.keys(expected));
    for (const [key, item] of Object.entries(expected))
      expectClose(record[key], item, tolerance, `${path}.${key}`);
  } else {
    expect(actual, path).toEqual(expected);
  }
}

it("matches the shared home ASCII field fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/home-ascii.cases.json", "utf8"),
  ) as Fixture;

  expect(fixture.cases).toHaveLength(113);
  expect(fixture.floatTolerance).toBeGreaterThan(0);
  for (const testCase of fixture.cases) {
    expectClose(
      run(testCase.op, testCase.input),
      testCase.expected,
      fixture.floatTolerance,
      testCase.name,
    );
  }
});
