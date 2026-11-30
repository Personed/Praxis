import { describe, expect, it } from "vitest";
import {
  buildColorRamp,
  DEFAULT_HORIZON,
  glyphIndex,
  HOME_ASCII_GLYPHS,
  HOME_ASCII_PALETTES,
  HOME_ASCII_SCALE,
  hash2,
  horizonLight,
  LIGHT_CUTOFF,
  oklabToRgb,
  parseHexColor,
  rgbToOklab,
  rippleStrength,
  trailStrength,
  valueNoise,
} from "./asciiField";

const options = { count: HOME_ASCII_GLYPHS.length, density: 1, flicker: 0, seed: 0 };

describe("home ASCII palette", () => {
  it("uses only the Paper / Graphite / Coral scale", () => {
    const scale = new Set(Object.values(HOME_ASCII_SCALE));
    for (const palette of Object.values(HOME_ASCII_PALETTES)) {
      for (const color of [...palette.wash, ...palette.ink])
        expect(scale.has(color as never)).toBe(true);
    }
    expect(HOME_ASCII_PALETTES.dark.wash).toContain(HOME_ASCII_SCALE.coral500);
    expect(HOME_ASCII_PALETTES.light.wash).toContain(HOME_ASCII_SCALE.coral500);
  });

  it("round-trips sRGB through Oklab and keeps the ramp endpoints", () => {
    expect(oklabToRgb(rgbToOklab([226, 102, 75]))).toEqual([226, 102, 75]);
    const ramp = buildColorRamp([HOME_ASCII_SCALE.coral900, HOME_ASCII_SCALE.coral50], 8);
    expect(ramp).toHaveLength(8);
    expect(ramp[0]).toEqual(parseHexColor(HOME_ASCII_SCALE.coral900));
    expect(ramp[7]).toEqual(parseHexColor(HOME_ASCII_SCALE.coral50));
  });

  it("parses short and long hex colours and rejects anything else", () => {
    expect(parseHexColor("#fff")).toEqual([255, 255, 255]);
    expect(parseHexColor("#E2664B")).toEqual([226, 102, 75]);
    expect(parseHexColor("coral")).toBeNull();
  });
});

describe("home ASCII field", () => {
  it("is deterministic", () => {
    expect(hash2(12, 34, 5)).toBe(hash2(12, 34, 5));
    expect(hash2(12, 34, 5)).not.toBe(hash2(12, 35, 5));
    expect(valueNoise(1.25, 3.5)).toBe(valueNoise(1.25, 3.5));
    expect(horizonLight(0.3, 0.5, DEFAULT_HORIZON)).toBe(horizonLight(0.3, 0.5, DEFAULT_HORIZON));
  });

  it("keeps the bottom of the stage (behind the composer) dark and lights the rim", () => {
    expect(horizonLight(0.5, 0.05, DEFAULT_HORIZON)).toBe(0);
    const rim = horizonLight(0.5, 0.28, DEFAULT_HORIZON);
    const sky = horizonLight(0.5, 0.98, DEFAULT_HORIZON);
    expect(rim).toBeGreaterThan(0.6);
    expect(sky).toBeLessThan(rim);
  });

  it("stays dark before the intro and stays in range everywhere", () => {
    expect(horizonLight(0.5, 0.28, { ...DEFAULT_HORIZON, intro: 0 })).toBe(0);
    for (let u = 0; u <= 1; u += 0.1) {
      for (let v = 0; v <= 1; v += 0.1) {
        const value = horizonLight(u, v, { ...DEFAULT_HORIZON, time: 37 });
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("home ASCII glyphs", () => {
  it("leaves unlit cells empty and picks brighter glyphs for brighter light", () => {
    expect(glyphIndex(LIGHT_CUTOFF / 2, 3, 4, 0, options)).toBe(-1);
    expect(glyphIndex(0.2, 3, 4, 0, options)).toBeLessThan(glyphIndex(1, 3, 4, 0, options));
    expect(glyphIndex(1, 3, 4, 0, options)).toBe(HOME_ASCII_GLYPHS.length - 1);
  });

  it("fills brighter cells first as density drops", () => {
    const count = (light: number) => {
      let shown = 0;
      for (let col = 0; col < 40; col++) {
        for (let row = 0; row < 40; row++) {
          if (glyphIndex(light, col, row, 0, { ...options, density: 0.5 }) >= 0) shown++;
        }
      }
      return shown;
    };
    expect(count(0.9)).toBeGreaterThan(count(0.2));
    expect(glyphIndex(1, 1, 1, 0, { ...options, density: 0 })).toBe(-1);
  });

  it("only flickers when asked to", () => {
    const still = Array.from({ length: 8 }, (_, tick) => glyphIndex(0.5, 7, 9, tick, options));
    expect(new Set(still).size).toBe(1);
  });

  it("scrambles around the pointer trail and click ripples, and fades with their life", () => {
    expect(trailStrength(0, 0, [{ x: 0, y: 0, life: 1 }], 0.1)).toBeCloseTo(1);
    expect(trailStrength(0.5, 0, [{ x: 0, y: 0, life: 1 }], 0.1)).toBeLessThan(0.01);
    expect(trailStrength(0, 0, [{ x: 0, y: 0, life: 0 }], 0.1)).toBe(0);
    expect(rippleStrength(0.35, 0, [{ x: 0, y: 0, age: 0.5 }])).toBeGreaterThan(0.2);
    expect(rippleStrength(0, 0, [{ x: 0, y: 0, age: 2 }])).toBe(0);
  });
});
