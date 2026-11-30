// Adapted from Gradient ASCII by David Haz (MIT + Commons Clause); see THIRD_PARTY_NOTICES.md.
/*
 * Home backdrop model: a horizon of light over a dark curve, sampled per
 * character cell and drawn as ASCII glyphs over a soft colour wash.
 *
 * Everything here is pure and deterministic (integer hashing, no DOM), so the
 * same field, palette ramp and glyph choice can be ported to the Rust UI
 * without depending on the canvas renderer in HomeAsciiBackdrop.tsx.
 */

/** sRGB channels, 0..255. */
export type Rgb = readonly [number, number, number];

export type HomeAsciiTheme = "dark" | "light";

export type HomeAsciiPalette = {
  /** Colour wash behind the glyphs, from the shadow edge to the brightest light. */
  wash: readonly string[];
  /** Glyph colours on the same scale as `wash`. */
  ink: readonly string[];
  /** Peak opacity of the wash, 0..1. */
  washOpacity: number;
  /** Peak opacity of the glyphs, 0..1. */
  glyphOpacity: number;
};

/** Paper / Graphite / Coral design scales (Coral 500 is the central accent). */
export const HOME_ASCII_SCALE = {
  paper50: "#F3F1EC",
  paper900: "#252420",
  graphite50: "#F8F7F4",
  graphite900: "#1F1E1C",
  coral50: "#FFF4F1",
  coral500: "#E2664B",
  coral900: "#470A01",
} as const;

const S = HOME_ASCII_SCALE;

export const HOME_ASCII_PALETTES: Record<HomeAsciiTheme, HomeAsciiPalette> = {
  dark: {
    wash: [S.coral900, S.coral500, S.coral50],
    ink: [S.coral500, S.coral50, S.paper50],
    washOpacity: 0.55,
    glyphOpacity: 0.8,
  },
  light: {
    wash: [S.coral50, S.coral500],
    ink: [S.coral500, S.coral900, S.graphite900],
    washOpacity: 0.32,
    glyphOpacity: 0.62,
  },
};

/** Dimmest to brightest. */
export const HOME_ASCII_GLYPHS = ":-=+*xX#%@";

/** Light below this draws neither wash nor glyph. */
export const LIGHT_CUTOFF = 0.05;

export const clamp01 = (value: number) => (value <= 0 ? 0 : value >= 1 ? 1 : value);

export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 32-bit integer hash of a lattice point, uniform in [0, 1). */
export function hash2(x: number, y: number, seed = 0): number {
  let h =
    Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. */
export function valueNoise(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export function parseHexColor(value: string): Rgb | null {
  const hex = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
}

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

const fromLinear = (v: number) => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055;
  return Math.round(clamp01(c) * 255);
};

export function rgbToOklab([r, g, b]: Rgb): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb([L, A, B]: readonly [number, number, number]): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** `steps` colours spread evenly over the stops, interpolated in Oklab. */
export function buildColorRamp(stops: readonly string[], steps: number): Rgb[] {
  const labs = stops.map((stop) => rgbToOklab(parseHexColor(stop) ?? [0, 0, 0]));
  if (labs.length === 0) labs.push([0, 0, 0]);
  if (labs.length === 1) labs.push(labs[0] as [number, number, number]);
  const count = Math.max(2, Math.floor(steps));
  return Array.from({ length: count }, (_, i) => {
    const x = (i / (count - 1)) * (labs.length - 1);
    const index = Math.min(labs.length - 2, Math.floor(x));
    const t = x - index;
    const a = labs[index] as [number, number, number];
    const b = labs[index + 1] as [number, number, number];
    return oklabToRgb([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]);
  });
}

export type HorizonParams = {
  /** Width / height of the stage. */
  aspect: number;
  /** Seconds of drift; 0 holds the light still. */
  time: number;
  /** How much the light wavers, 0..2. */
  flow: number;
  /** Softness of the rim, 0..1. */
  softness: number;
  /** Intro progress, 0 (dark) .. 1 (fully lit). */
  intro: number;
  seed: number;
};

export const DEFAULT_HORIZON: HorizonParams = {
  aspect: 16 / 9,
  time: 0,
  flow: 0.6,
  softness: 0.5,
  intro: 1,
  seed: 0,
};

/**
 * Light at (u, v) of the stage: u runs left → right and v bottom → top, both
 * 0..1. A dark curve fills the bottom of the stage (where the composer sits);
 * its rim glows brightest and the glow fades towards the top.
 */
export function horizonLight(u: number, v: number, p: HorizonParams): number {
  const aspect = Math.max(0.2, p.aspect);
  const span = 0.5 * Math.max(aspect, 0.75);
  const drift = p.time * 0.11;
  let x = (u - 0.5) * aspect;
  let y = v - 0.5;
  const wx = valueNoise(x * 1.7 + drift, y * 1.7, p.seed) - 0.5;
  const wy = valueNoise(x * 1.7 + 7.3, y * 1.7 - drift * 0.8, p.seed + 1) - 0.5;
  x += wx * 0.16 * p.flow;
  y += wy * 0.1 * p.flow;
  const nx = x / span;
  const arch = -0.24 - 0.17 * nx * nx + 0.015 * Math.sin(p.time * 0.5);
  const edge = y - arch;
  const inside = smoothstep(-0.012, 0.012, edge);
  if (inside <= 0) return 0;
  const width = 0.025 + 0.05 * clamp01(p.softness);
  const rim = Math.exp(-(edge * edge) / (2 * width * width));
  const reach = 0.2 + 0.2 * clamp01(p.softness);
  const sunX = 0.1 * Math.sin(p.time * 0.23) * span;
  const sun = 0.6 + 0.4 * Math.exp(-((x - sunX) ** 2) / (0.5 * span * span));
  const glow = Math.exp(-Math.max(edge, 0) / reach) * sun;
  const reveal = smoothstep(0, 1, (clamp01(p.intro) * 1.5 - Math.abs(edge) * 1.2) / 0.35);
  return clamp01(Math.max(rim * 0.95, glow * 0.85) * inside * reveal);
}

export type GlyphOptions = {
  /** Glyphs available (HOME_ASCII_GLYPHS.length). */
  count: number;
  /** Share of lit cells that show a glyph, 0..1; brighter cells fill first. */
  density: number;
  /** How much glyphs swap brightness with their neighbours, 0..1. */
  flicker: number;
  seed: number;
};

/** Glyph index for a cell, or -1 for an empty cell. `tick` advances the flicker. */
export function glyphIndex(
  light: number,
  col: number,
  row: number,
  tick: number,
  { count, density, flicker, seed }: GlyphOptions,
): number {
  if (light < LIGHT_CUTOFF || count <= 0) return -1;
  if (hash2(col, row, seed) > clamp01(density) * (0.45 + 0.75 * light)) return -1;
  const wobble = (hash2(col + tick * 131, row, seed + 7) - 0.5) * clamp01(flicker) * 0.35;
  const tone = clamp01(light ** 0.75 + wobble);
  return Math.min(count - 1, Math.round(tone * (count - 1)));
}

/** A random glyph for a scrambled cell; changes every `frame`. */
export function scrambledGlyph(col: number, row: number, frame: number, count: number): number {
  return Math.floor(hash2(col * 3 + frame * 17, row * 5 - frame, 91) * count);
}

export type TrailPoint = { x: number; y: number; life: number };

/** Scramble strength (0..1) near the pointer trail; units are stage heights. */
export function trailStrength(
  x: number,
  y: number,
  trail: readonly TrailPoint[],
  radius: number,
): number {
  let strength = 0;
  const r2 = radius * radius;
  for (const point of trail) {
    if (point.life <= 0) continue;
    const dx = x - point.x;
    const dy = y - point.y;
    strength = Math.max(strength, point.life * Math.exp(-(dx * dx + dy * dy) / r2));
  }
  return strength;
}

export type Ripple = { x: number; y: number; age: number };

export const RIPPLE_LIFE = 1.2;

/** Scramble strength (0..1) of the rings sent out by clicks. */
export function rippleStrength(x: number, y: number, ripples: readonly Ripple[]): number {
  let strength = 0;
  for (const ripple of ripples) {
    if (ripple.age >= RIPPLE_LIFE) continue;
    const fade = 1 - ripple.age / RIPPLE_LIFE;
    const d = Math.hypot(x - ripple.x, y - ripple.y);
    const ring = Math.exp(-(((d - ripple.age * 0.7) / 0.05) ** 2));
    strength = Math.max(strength, ring * fade * fade);
  }
  return strength;
}
