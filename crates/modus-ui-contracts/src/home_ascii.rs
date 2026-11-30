//! Home backdrop ASCII field model, ported from
//! `apps/desktop/src/renderer/src/features/home/asciiField.ts`.
//!
//! Adapted from Gradient ASCII by David Haz (MIT + Commons Clause); see
//! THIRD_PARTY_NOTICES.md.
//!
//! Everything here is pure and deterministic. Integer hashing reproduces the
//! JavaScript `| 0`, `Math.imul` and `>>>` semantics bit for bit; float helpers
//! follow the same operation order as the renderer, so results only differ
//! from V8 by libm rounding in `exp`/`sin`/`cbrt`/`pow`/`hypot`. Canvas
//! drawing, the animation loop, pointer trail capture and ripple lifetimes
//! stay host-bound in `HomeAsciiBackdrop.tsx`.

/// sRGB channels, 0..255.
pub type Rgb = [u8; 3];
/// Oklab `[L, a, b]`.
pub type Oklab = [f64; 3];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HomeAsciiTheme {
    Dark,
    Light,
}

impl HomeAsciiTheme {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HomeAsciiPalette {
    /// Colour wash behind the glyphs, from the shadow edge to the brightest light.
    pub wash: &'static [&'static str],
    /// Glyph colours on the same scale as `wash`.
    pub ink: &'static [&'static str],
    /// Peak opacity of the wash, 0..1.
    pub wash_opacity: f64,
    /// Peak opacity of the glyphs, 0..1.
    pub glyph_opacity: f64,
}

/// Paper / Graphite / Coral design scales (Coral 500 is the central accent).
pub mod scale {
    pub const PAPER_50: &str = "#F3F1EC";
    pub const PAPER_900: &str = "#252420";
    pub const GRAPHITE_50: &str = "#F8F7F4";
    pub const GRAPHITE_900: &str = "#1F1E1C";
    pub const CORAL_50: &str = "#FFF4F1";
    pub const CORAL_500: &str = "#E2664B";
    pub const CORAL_900: &str = "#470A01";
}

/// `HOME_ASCII_SCALE` entries in TypeScript declaration order.
pub const HOME_ASCII_SCALE: [(&str, &str); 7] = [
    ("paper50", scale::PAPER_50),
    ("paper900", scale::PAPER_900),
    ("graphite50", scale::GRAPHITE_50),
    ("graphite900", scale::GRAPHITE_900),
    ("coral50", scale::CORAL_50),
    ("coral500", scale::CORAL_500),
    ("coral900", scale::CORAL_900),
];

pub const HOME_ASCII_DARK_PALETTE: HomeAsciiPalette = HomeAsciiPalette {
    wash: &[scale::CORAL_900, scale::CORAL_500, scale::CORAL_50],
    ink: &[scale::CORAL_500, scale::CORAL_50, scale::PAPER_50],
    wash_opacity: 0.55,
    glyph_opacity: 0.8,
};

pub const HOME_ASCII_LIGHT_PALETTE: HomeAsciiPalette = HomeAsciiPalette {
    wash: &[scale::CORAL_50, scale::CORAL_500],
    ink: &[scale::CORAL_500, scale::CORAL_900, scale::GRAPHITE_900],
    wash_opacity: 0.32,
    glyph_opacity: 0.62,
};

pub fn home_ascii_palette(theme: HomeAsciiTheme) -> HomeAsciiPalette {
    match theme {
        HomeAsciiTheme::Dark => HOME_ASCII_DARK_PALETTE,
        HomeAsciiTheme::Light => HOME_ASCII_LIGHT_PALETTE,
    }
}

/// Dimmest to brightest.
pub const HOME_ASCII_GLYPHS: &str = ":-=+*xX#%@";

/// Light below this draws neither wash nor glyph.
pub const LIGHT_CUTOFF: f64 = 0.05;

/// Seconds a click ripple stays visible.
pub const RIPPLE_LIFE: f64 = 1.2;

/// JavaScript `Math.max(a, b)` for the non-signed-zero cases used here: NaN wins.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a >= b {
        a
    } else {
        b
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a <= b {
        a
    } else {
        b
    }
}

/// JavaScript `Math.round`: halves round towards +infinity.
pub fn js_round(value: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// JavaScript `ToInt32` (the `value | 0` coercion).
pub fn to_int32(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }
    let modulo = value.trunc().rem_euclid(4_294_967_296.0);
    (modulo as u64 as u32) as i32
}

/// Clamps to 0..1; NaN passes through and -0 becomes +0, like the TypeScript
/// comparison chain (`f64::clamp` would keep -0).
#[allow(clippy::manual_clamp)]
pub fn clamp01(value: f64) -> f64 {
    if value <= 0.0 {
        0.0
    } else if value >= 1.0 {
        1.0
    } else {
        value
    }
}

pub fn smoothstep(edge0: f64, edge1: f64, value: f64) -> f64 {
    let t = clamp01((value - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

/// 32-bit integer hash of a lattice point, uniform in [0, 1).
///
/// Arguments are JavaScript numbers: each is coerced with `ToInt32` first.
pub fn hash2(x: f64, y: f64, seed: f64) -> f64 {
    let x = to_int32(x) as u32;
    let y = to_int32(y) as u32;
    let seed = to_int32(seed) as u32;
    let mut h =
        x.wrapping_mul(0x27d4_eb2d) ^ y.wrapping_mul(0x1656_67b1) ^ seed.wrapping_mul(0x9e37_79b9);
    h = (h ^ (h >> 15)).wrapping_mul(0x85eb_ca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    f64::from(h) / 4_294_967_296.0
}

/// Smooth value noise in [0, 1].
pub fn value_noise(x: f64, y: f64, seed: f64) -> f64 {
    let ix = x.floor();
    let iy = y.floor();
    let fx = x - ix;
    let fy = y - iy;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);
    let a = hash2(ix, iy, seed);
    let b = hash2(ix + 1.0, iy, seed);
    let c = hash2(ix, iy + 1.0, seed);
    let d = hash2(ix + 1.0, iy + 1.0, seed);
    a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

/// JavaScript `String.prototype.trim` whitespace (WhiteSpace + LineTerminator).
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `#rgb` or `#rrggbb` (case-insensitive, surrounding whitespace ignored).
pub fn parse_hex_color(value: &str) -> Option<Rgb> {
    let hex = value.trim_matches(is_js_whitespace).strip_prefix('#')?;
    if !(hex.len() == 3 || hex.len() == 6) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let full: Vec<u8> = if hex.len() == 3 {
        hex.bytes().flat_map(|b| [b, b]).collect()
    } else {
        hex.bytes().collect()
    };
    let channel = |i: usize| {
        let pair = std::str::from_utf8(&full[i..i + 2]).ok()?;
        u8::from_str_radix(pair, 16).ok()
    };
    Some([channel(0)?, channel(2)?, channel(4)?])
}

fn to_linear(c: u8) -> f64 {
    let v = f64::from(c) / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn from_linear(v: f64) -> u8 {
    let c = if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * js_max(v, 0.0).powf(1.0 / 2.4) - 0.055
    };
    // NaN (only reachable from NaN Oklab input) saturates to 0.
    js_round(clamp01(c) * 255.0) as u8
}

#[allow(clippy::excessive_precision)]
pub fn rgb_to_oklab([r, g, b]: Rgb) -> Oklab {
    let lr = to_linear(r);
    let lg = to_linear(g);
    let lb = to_linear(b);
    let l = (0.412_221_470_8 * lr + 0.536_332_536_3 * lg + 0.051_445_992_9 * lb).cbrt();
    let m = (0.211_903_498_2 * lr + 0.680_699_545_1 * lg + 0.107_396_956_6 * lb).cbrt();
    let s = (0.088_302_461_9 * lr + 0.281_718_837_6 * lg + 0.629_978_700_5 * lb).cbrt();
    [
        0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s,
        1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s,
        0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s,
    ]
}

#[allow(clippy::excessive_precision)]
pub fn oklab_to_rgb([lightness, a, b]: Oklab) -> Rgb {
    let l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powf(3.0);
    let m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powf(3.0);
    let s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b).powf(3.0);
    [
        from_linear(4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s),
        from_linear(-1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s),
        from_linear(-0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s),
    ]
}

/// `steps` colours spread evenly over the stops, interpolated in Oklab.
///
/// `steps` is a JavaScript number: it is floored and raised to at least 2.
/// NaN yields an empty ramp (JS `Array.from({ length: NaN })`); counts beyond
/// the JS array limit, where the renderer would throw, also yield an empty ramp.
pub fn build_color_ramp(stops: &[&str], steps: f64) -> Vec<Rgb> {
    let mut labs: Vec<Oklab> = stops
        .iter()
        .map(|stop| rgb_to_oklab(parse_hex_color(stop).unwrap_or([0, 0, 0])))
        .collect();
    if labs.is_empty() {
        labs.push([0.0, 0.0, 0.0]);
    }
    if labs.len() == 1 {
        labs.push(labs[0]);
    }
    let count = js_max(2.0, steps.floor());
    if count.is_nan() || count > f64::from(u32::MAX) {
        return Vec::new();
    }
    let count = count as usize;
    let last_segment = (labs.len() - 2) as f64;
    (0..count)
        .map(|i| {
            let x = (i as f64 / (count - 1) as f64) * (labs.len() - 1) as f64;
            let index = js_min(last_segment, x.floor());
            let t = x - index;
            let a = labs[index as usize];
            let b = labs[index as usize + 1];
            oklab_to_rgb([
                a[0] + (b[0] - a[0]) * t,
                a[1] + (b[1] - a[1]) * t,
                a[2] + (b[2] - a[2]) * t,
            ])
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HorizonParams {
    /// Width / height of the stage.
    pub aspect: f64,
    /// Seconds of drift; 0 holds the light still.
    pub time: f64,
    /// How much the light wavers, 0..2.
    pub flow: f64,
    /// Softness of the rim, 0..1.
    pub softness: f64,
    /// Intro progress, 0 (dark) .. 1 (fully lit).
    pub intro: f64,
    /// JavaScript number; coerced with `ToInt32` when hashed.
    pub seed: f64,
}

pub const DEFAULT_HORIZON: HorizonParams = HorizonParams {
    aspect: 16.0 / 9.0,
    time: 0.0,
    flow: 0.6,
    softness: 0.5,
    intro: 1.0,
    seed: 0.0,
};

impl Default for HorizonParams {
    fn default() -> Self {
        DEFAULT_HORIZON
    }
}

/// Light at (u, v) of the stage: u runs left → right and v bottom → top, both
/// 0..1. A dark curve fills the bottom of the stage (where the composer sits);
/// its rim glows brightest and the glow fades towards the top.
pub fn horizon_light(u: f64, v: f64, p: &HorizonParams) -> f64 {
    let aspect = js_max(0.2, p.aspect);
    let span = 0.5 * js_max(aspect, 0.75);
    let drift = p.time * 0.11;
    let mut x = (u - 0.5) * aspect;
    let mut y = v - 0.5;
    let wx = value_noise(x * 1.7 + drift, y * 1.7, p.seed) - 0.5;
    let wy = value_noise(x * 1.7 + 7.3, y * 1.7 - drift * 0.8, p.seed + 1.0) - 0.5;
    x += wx * 0.16 * p.flow;
    y += wy * 0.1 * p.flow;
    let nx = x / span;
    let arch = -0.24 - 0.17 * nx * nx + 0.015 * (p.time * 0.5).sin();
    let edge = y - arch;
    let inside = smoothstep(-0.012, 0.012, edge);
    if inside <= 0.0 {
        return 0.0;
    }
    let width = 0.025 + 0.05 * clamp01(p.softness);
    let rim = (-(edge * edge) / (2.0 * width * width)).exp();
    let reach = 0.2 + 0.2 * clamp01(p.softness);
    let sun_x = 0.1 * (p.time * 0.23).sin() * span;
    let sun = 0.6 + 0.4 * (-(x - sun_x).powf(2.0) / (0.5 * span * span)).exp();
    let glow = (-js_max(edge, 0.0) / reach).exp() * sun;
    let reveal = smoothstep(0.0, 1.0, (clamp01(p.intro) * 1.5 - edge.abs() * 1.2) / 0.35);
    clamp01(js_max(rim * 0.95, glow * 0.85) * inside * reveal)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlyphOptions {
    /// Glyphs available (`HOME_ASCII_GLYPHS.len()`).
    pub count: usize,
    /// Share of lit cells that show a glyph, 0..1; brighter cells fill first.
    pub density: f64,
    /// How much glyphs swap brightness with their neighbours, 0..1.
    pub flicker: f64,
    /// JavaScript number; coerced with `ToInt32` when hashed.
    pub seed: f64,
}

/// Glyph index for a cell, or `None` for an empty cell (`-1` in TypeScript).
/// `tick` advances the flicker.
pub fn glyph_index(
    light: f64,
    col: i32,
    row: i32,
    tick: i32,
    options: &GlyphOptions,
) -> Option<usize> {
    let GlyphOptions {
        count,
        density,
        flicker,
        seed,
    } = *options;
    if light < LIGHT_CUTOFF || count == 0 {
        return None;
    }
    let (col, row, tick) = (f64::from(col), f64::from(row), f64::from(tick));
    if hash2(col, row, seed) > clamp01(density) * (0.45 + 0.75 * light) {
        return None;
    }
    let wobble = (hash2(col + tick * 131.0, row, seed + 7.0) - 0.5) * clamp01(flicker) * 0.35;
    let tone = clamp01(light.powf(0.75) + wobble);
    let last = (count - 1) as f64;
    let index = js_min(last, js_round(tone * last));
    // NaN light gives NaN in TypeScript; Rust reports an empty cell.
    if index.is_nan() {
        None
    } else {
        Some(index as usize)
    }
}

/// A random glyph for a scrambled cell; changes every `frame`.
pub fn scrambled_glyph(col: i32, row: i32, frame: i32, count: usize) -> usize {
    let (col, row, frame) = (f64::from(col), f64::from(row), f64::from(frame));
    (hash2(col * 3.0 + frame * 17.0, row * 5.0 - frame, 91.0) * count as f64).floor() as usize
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrailPoint {
    pub x: f64,
    pub y: f64,
    pub life: f64,
}

/// Scramble strength (0..1) near the pointer trail; units are stage heights.
pub fn trail_strength(x: f64, y: f64, trail: &[TrailPoint], radius: f64) -> f64 {
    let r2 = radius * radius;
    trail
        .iter()
        .filter(|point| point.life > 0.0 || point.life.is_nan())
        .fold(0.0, |strength, point| {
            let dx = x - point.x;
            let dy = y - point.y;
            js_max(strength, point.life * (-(dx * dx + dy * dy) / r2).exp())
        })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ripple {
    pub x: f64,
    pub y: f64,
    pub age: f64,
}

/// Scramble strength (0..1) of the rings sent out by clicks.
pub fn ripple_strength(x: f64, y: f64, ripples: &[Ripple]) -> f64 {
    ripples
        .iter()
        .filter(|ripple| ripple.age < RIPPLE_LIFE || ripple.age.is_nan())
        .fold(0.0, |strength, ripple| {
            let fade = 1.0 - ripple.age / RIPPLE_LIFE;
            let d = (x - ripple.x).hypot(y - ripple.y);
            let ring = (-((d - ripple.age * 0.7) / 0.05).powf(2.0)).exp();
            js_max(strength, ring * fade * fade)
        })
}
