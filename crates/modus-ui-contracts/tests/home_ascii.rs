use modus_ui_contracts::home_ascii::{
    DEFAULT_HORIZON, GlyphOptions, HOME_ASCII_GLYPHS, HOME_ASCII_SCALE, HomeAsciiTheme,
    HorizonParams, LIGHT_CUTOFF, RIPPLE_LIFE, Ripple, TrailPoint, build_color_ramp, clamp01,
    glyph_index, hash2, home_ascii_palette, horizon_light, oklab_to_rgb, parse_hex_color,
    rgb_to_oklab, ripple_strength, scrambled_glyph, smoothstep, trail_strength, value_noise,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    float_tolerance: f64,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    op: String,
    input: Value,
    expected: Value,
}

fn num(value: &Value) -> f64 {
    match value {
        Value::String(text) if text == "NaN" => f64::NAN,
        other => other.as_f64().expect("number"),
    }
}

fn int(value: &Value) -> i32 {
    i32::try_from(value.as_i64().expect("integer")).expect("i32")
}

fn nums(value: &Value) -> Vec<f64> {
    value.as_array().expect("array").iter().map(num).collect()
}

fn rgb(value: &Value) -> [u8; 3] {
    let channels: Vec<u8> = value
        .as_array()
        .expect("rgb")
        .iter()
        .map(|c| u8::try_from(c.as_u64().expect("channel")).expect("u8"))
        .collect();
    channels.try_into().expect("three channels")
}

fn horizon(value: &Value) -> HorizonParams {
    HorizonParams {
        aspect: num(&value["aspect"]),
        time: num(&value["time"]),
        flow: num(&value["flow"]),
        softness: num(&value["softness"]),
        intro: num(&value["intro"]),
        seed: num(&value["seed"]),
    }
}

fn glyph_json(index: Option<usize>) -> Value {
    index.map_or(json!(-1), |index| json!(index))
}

/// Compares JSON trees: integers and strings exactly, floats within `tolerance`.
fn assert_close(actual: &Value, expected: &Value, tolerance: f64, path: &str) {
    match (actual, expected) {
        (Value::Number(a), Value::Number(e)) if !(a.is_f64() || e.is_f64()) => {
            assert_eq!(a.as_i64(), e.as_i64(), "{path}");
        }
        (Value::Number(a), Value::Number(e)) => {
            let (a, e) = (a.as_f64().unwrap(), e.as_f64().unwrap());
            assert!((a - e).abs() <= tolerance, "{path}: {a} != {e}");
        }
        (Value::Array(a), Value::Array(e)) => {
            assert_eq!(a.len(), e.len(), "{path} length");
            for (i, (a, e)) in a.iter().zip(e).enumerate() {
                assert_close(a, e, tolerance, &format!("{path}[{i}]"));
            }
        }
        (Value::Object(a), Value::Object(e)) => {
            assert_eq!(
                a.keys().collect::<Vec<_>>(),
                e.keys().collect::<Vec<_>>(),
                "{path} keys"
            );
            for (key, e) in e {
                assert_close(&a[key], e, tolerance, &format!("{path}.{key}"));
            }
        }
        _ => assert_eq!(actual, expected, "{path}"),
    }
}

fn palette_json(theme: HomeAsciiTheme) -> Value {
    let palette = home_ascii_palette(theme);
    json!({
        "wash": palette.wash,
        "ink": palette.ink,
        "washOpacity": palette.wash_opacity,
        "glyphOpacity": palette.glyph_opacity,
    })
}

fn constants() -> Value {
    let scale: serde_json::Map<String, Value> = HOME_ASCII_SCALE
        .iter()
        .map(|(name, hex)| ((*name).to_owned(), json!(hex)))
        .collect();
    let h = DEFAULT_HORIZON;
    json!({
        "scale": scale,
        "palettes": {
            "dark": palette_json(HomeAsciiTheme::Dark),
            "light": palette_json(HomeAsciiTheme::Light),
        },
        "glyphs": HOME_ASCII_GLYPHS,
        "lightCutoff": LIGHT_CUTOFF,
        "rippleLife": RIPPLE_LIFE,
        "defaultHorizon": {
            "aspect": h.aspect, "time": 0, "flow": h.flow, "softness": h.softness,
            "intro": 1, "seed": 0,
        },
    })
}

fn run(op: &str, input: &Value) -> Value {
    match op {
        "constants" => constants(),
        "clamp01" => json!(clamp01(num(&input["value"]))),
        "smoothstep" => json!(smoothstep(
            num(&input["edge0"]),
            num(&input["edge1"]),
            num(&input["value"])
        )),
        "hash2" => json!(hash2(
            num(&input["x"]),
            num(&input["y"]),
            num(&input["seed"])
        )),
        "valueNoise" => json!(value_noise(
            num(&input["x"]),
            num(&input["y"]),
            num(&input["seed"])
        )),
        "parseHexColor" => json!(parse_hex_color(input["value"].as_str().unwrap())),
        "rgbToOklab" => json!(rgb_to_oklab(rgb(&input["rgb"]))),
        "oklabToRgb" => {
            let lab: [f64; 3] = nums(&input["lab"]).try_into().unwrap();
            json!(oklab_to_rgb(lab))
        }
        "oklabRoundTrip" => json!(oklab_to_rgb(rgb_to_oklab(rgb(&input["rgb"])))),
        "buildColorRamp" => {
            let stops: Vec<&str> = input["stops"]
                .as_array()
                .unwrap()
                .iter()
                .map(|stop| stop.as_str().unwrap())
                .collect();
            json!(build_color_ramp(&stops, num(&input["steps"])))
        }
        "horizonLight" => {
            let params = horizon(&input["params"]);
            let vs = nums(&input["vs"]);
            let light: Vec<f64> = nums(&input["us"])
                .into_iter()
                .flat_map(|u| vs.iter().map(move |&v| horizon_light(u, v, &params)))
                .collect();
            json!(light)
        }
        "glyphIndex" => {
            let o = &input["options"];
            let options = GlyphOptions {
                count: usize::try_from(o["count"].as_u64().unwrap()).unwrap(),
                density: num(&o["density"]),
                flicker: num(&o["flicker"]),
                seed: num(&o["seed"]),
            };
            let cells: Vec<(i32, i32)> = input["cells"]
                .as_array()
                .unwrap()
                .iter()
                .map(|cell| (int(&cell[0]), int(&cell[1])))
                .collect();
            let lights = nums(&input["lights"]);
            let mut out = Vec::new();
            for tick in input["ticks"].as_array().unwrap().iter().map(int) {
                for &light in &lights {
                    for &(col, row) in &cells {
                        out.push(glyph_json(glyph_index(light, col, row, tick, &options)));
                    }
                }
            }
            Value::Array(out)
        }
        "scrambledGlyph" => Value::Array(
            input["cells"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| {
                    let count = usize::try_from(c[3].as_u64().unwrap()).unwrap();
                    json!(scrambled_glyph(int(&c[0]), int(&c[1]), int(&c[2]), count))
                })
                .collect(),
        ),
        "trailStrength" => {
            let trail: Vec<TrailPoint> = input["trail"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| TrailPoint {
                    x: num(&p["x"]),
                    y: num(&p["y"]),
                    life: num(&p["life"]),
                })
                .collect();
            json!(trail_strength(
                num(&input["x"]),
                num(&input["y"]),
                &trail,
                num(&input["radius"])
            ))
        }
        "rippleStrength" => {
            let ripples: Vec<Ripple> = input["ripples"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| Ripple {
                    x: num(&r["x"]),
                    y: num(&r["y"]),
                    age: num(&r["age"]),
                })
                .collect();
            json!(ripple_strength(
                num(&input["x"]),
                num(&input["y"]),
                &ripples
            ))
        }
        other => panic!("unknown op {other}"),
    }
}

#[test]
fn home_ascii_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/home-ascii.cases.json"
    ))
    .expect("fixture");
    assert_eq!(fixture.cases.len(), 113);
    assert!(fixture.float_tolerance > 0.0 && fixture.float_tolerance <= 1e-9);
    for case in &fixture.cases {
        let actual = run(&case.op, &case.input);
        assert_close(&actual, &case.expected, fixture.float_tolerance, &case.name);
        if case.op == "hash2" {
            // The hash is integer arithmetic: its 32-bit numerator must match exactly
            // (serde_json float parsing alone may be one ulp off).
            let bits = |value: &Value| (value.as_f64().unwrap() * 4_294_967_296.0).round();
            assert_eq!(bits(&actual), bits(&case.expected), "{} bits", case.name);
        }
    }
}

#[test]
fn home_ascii_rust_edges() {
    assert!(clamp01(f64::NAN).is_nan());
    assert_eq!(build_color_ramp(&["#fff"], f64::NAN), Vec::<[u8; 3]>::new());
    assert_eq!(
        build_color_ramp(&["#fff"], f64::INFINITY),
        Vec::<[u8; 3]>::new()
    );
    assert_eq!(oklab_to_rgb([f64::NAN, 0.0, 0.0]), [0, 0, 0]);
    assert_eq!(
        hash2(f64::NAN, f64::INFINITY, -f64::INFINITY),
        hash2(0.0, 0.0, 0.0)
    );
    let options = GlyphOptions {
        count: 10,
        density: 1.0,
        flicker: 0.0,
        seed: 0.0,
    };
    assert_eq!(glyph_index(f64::NAN, 0, 0, 0, &options), None);
    assert_eq!(HomeAsciiTheme::parse("dark"), Some(HomeAsciiTheme::Dark));
    assert_eq!(HomeAsciiTheme::parse("sepia"), None);
    assert_eq!(HorizonParams::default(), DEFAULT_HORIZON);
}
