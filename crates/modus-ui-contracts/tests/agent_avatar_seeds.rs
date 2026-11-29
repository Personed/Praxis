use modus_ui_contracts::{
    agent_avatar_seed, avatar_eye_index, copy_avatar_seed, face_for_avatar_seed,
    normalize_avatar_seed,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct AvatarSeedsFixture {
    version: u32,
    cases: Vec<AvatarSeedsCase>,
}

#[derive(Debug, Deserialize)]
struct AvatarSeedsCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

fn nullable_string<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a str> {
    value
        .filter(|entry| !entry.is_null())
        .and_then(serde_json::Value::as_str)
}

#[test]
fn avatar_seeds_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agents/agent-avatar-seeds.cases.json");
    let fixture: AvatarSeedsFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "eye-index" => serde_json::json!(avatar_eye_index(
                case.input
                    .get("seed")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
            )),
            "copy-seed" => serde_json::Value::String(copy_avatar_seed(
                case.input
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                nullable_string(case.input.get("avatarSeed")),
                case.input
                    .get("random")
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
            )),
            "face-for-seed" => face_for_avatar_seed(nullable_string(case.input.get("seed")))
                .map_or(serde_json::Value::Null, |face| {
                    serde_json::Value::String(face.to_string())
                }),
            "normalize" => match normalize_avatar_seed(nullable_string(case.input.get("value"))) {
                Ok(value) => serde_json::json!({ "value": value }),
                Err(error) => serde_json::json!({ "error": error }),
            },
            "agent-seed" => serde_json::Value::String(agent_avatar_seed(
                case.input
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                nullable_string(case.input.get("avatarSeed")),
            )),
            operation => panic!("unknown operation {operation}"),
        };
        if case.operation == "eye-index" {
            assert_eq!(actual.as_u64(), case.expected.as_u64(), "{}", case.name);
        } else {
            assert_eq!(actual, case.expected, "{}", case.name);
        }
    }
}
