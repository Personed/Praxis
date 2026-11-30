use modus_ui_contracts::{
    DictationAvailability, DictationEvent, DictationPhase, dictation_commit_text,
    dictation_error_message, dictation_insertion, dictation_status_label, dictation_stop_control,
    dictation_toggle_action, format_dictation_clock, initial_dictation_phase,
    is_benign_dictation_error, is_dictation_live, level_from_byte_time_domain,
    level_from_time_domain, merge_transcript, next_dictation_phase, resolve_dictation_availability,
    shared_word_prefix, smooth_level, split_transcript_words,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    operation: String,
    input: Value,
    expected: Value,
}

/// Fixture numbers are JSON numbers or `NaN`/`Infinity`/`-Infinity`/`-0` strings.
fn num(value: &Value) -> f64 {
    match value {
        Value::String(text) => match text.as_str() {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            "-0" => -0.0,
            other => panic!("unexpected number text {other}"),
        },
        other => other.as_f64().expect("number"),
    }
}

/// Expected numeric outputs are JavaScript `String(value)`; compare bit-for-bit.
fn assert_js_number(actual: f64, expected: &Value, name: &str) {
    let expected: f64 = expected
        .as_str()
        .expect("string-encoded number")
        .parse()
        .expect("parsable number");
    if expected.is_nan() {
        assert!(actual.is_nan(), "{name}: expected NaN, got {actual}");
    } else {
        assert_eq!(actual, expected, "{name}");
    }
}

fn phase(value: &Value) -> DictationPhase {
    DictationPhase::parse(value.as_str().unwrap()).expect("known phase")
}

fn text<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key].as_str().unwrap()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item.as_str().unwrap().to_string())
        .collect()
}

fn event(value: &Value) -> DictationEvent {
    let flag = |key: &str| value[key].as_bool().unwrap();
    match value["type"].as_str().unwrap() {
        "start" => DictationEvent::Start,
        "startFailed" => DictationEvent::StartFailed,
        "stop" => DictationEvent::Stop,
        "cancel" => DictationEvent::Cancel {
            available: flag("available"),
        },
        "end" => DictationEvent::End {
            has_error: flag("hasError"),
        },
        "availability" => DictationEvent::Availability {
            available: flag("available"),
        },
        other => panic!("unknown event {other}"),
    }
}

fn level(input: &Value) -> f64 {
    let samples: Vec<Option<f64>> = input["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|sample| (!sample.is_null()).then(|| num(sample)))
        .collect();
    if input["kind"] == "uint8" {
        let bytes: Vec<u8> = samples
            .iter()
            .map(|sample| sample.expect("dense bytes") as u8)
            .collect();
        level_from_byte_time_domain(&bytes)
    } else {
        level_from_time_domain(&samples)
    }
}

fn evaluate(case: &Case) {
    let input = &case.input;
    let name = case.name.as_str();
    let actual: Value = match case.operation.as_str() {
        "availability" => match resolve_dictation_availability(
            input["recognition"].as_bool().unwrap(),
            input["hostBlockedReason"].as_str(),
        ) {
            DictationAvailability::Available => json!({ "available": true }),
            DictationAvailability::Unavailable { reason } => {
                json!({ "available": false, "reason": reason })
            }
        },
        "split" => json!(split_transcript_words(text(input, "text"))),
        "merge" => json!(merge_transcript(
            text(input, "finalText"),
            text(input, "interimText")
        )),
        "insertion" => json!(dictation_insertion(
            text(input, "draftBeforeCaret"),
            text(input, "dictated")
        )),
        "sharedPrefix" => json!(shared_word_prefix(
            &strings(&input["previous"]),
            &strings(&input["next"])
        )),
        "clock" => json!(format_dictation_clock(num(&input["seconds"]))),
        "smooth" => {
            let actual = smooth_level(
                num(&input["previous"]),
                num(&input["target"]),
                num(&input["dtSeconds"]),
            );
            return assert_js_number(actual, &case.expected, name);
        }
        "level" => return assert_js_number(level(input), &case.expected, name),
        "errorMessage" => {
            let message = dictation_error_message(text(input, "code"));
            match message.vars() {
                Some(vars) => json!({ "key": message.key, "vars": vars }),
                None => json!({ "key": message.key }),
            }
        }
        "benign" => json!(is_benign_dictation_error(text(input, "code"))),
        "statusLabel" => {
            json!(DictationPhase::parse(text(input, "phase")).and_then(dictation_status_label))
        }
        "initialPhase" => {
            json!(initial_dictation_phase(input["available"].as_bool().unwrap()).as_str())
        }
        "live" => json!(is_dictation_live(phase(&input["phase"]))),
        "toggleAction" => json!(dictation_toggle_action(phase(&input["phase"])).as_str()),
        "stopControl" => json!(dictation_stop_control(phase(&input["phase"])).as_str()),
        "transition" => {
            json!(next_dictation_phase(phase(&input["phase"]), event(&input["event"])).as_str())
        }
        "commitText" => json!(dictation_commit_text(
            text(input, "transcript"),
            input["cancelled"].as_bool().unwrap()
        )),
        other => panic!("unknown operation {other}"),
    };
    assert_eq!(actual, case.expected, "{name}");
}

#[test]
fn dictation_model_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/dictation-model.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    assert!(fixture.cases.len() >= 200);
    for case in &fixture.cases {
        evaluate(case);
    }
}

#[test]
fn availability_helpers_expose_reason() {
    let blocked = resolve_dictation_availability(true, Some("dictation.unavailable.macShell"));
    assert!(!blocked.is_available());
    assert_eq!(blocked.reason(), Some("dictation.unavailable.macShell"));
    assert_eq!(resolve_dictation_availability(true, None).reason(), None);
}
