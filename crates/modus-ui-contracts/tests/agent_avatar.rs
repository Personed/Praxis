use modus_ui_contracts::{
    agent_avatar_drawn_face, agent_avatar_face_profile, agent_avatar_for_id,
    agent_avatar_presentation, agent_avatar_state, member_avatar,
};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
struct AgentAvatarFixture {
    version: u32,
    cases: Vec<AgentAvatarCase>,
}

#[derive(Debug, Deserialize)]
struct AgentAvatarCase {
    name: String,
    operation: String,
    input: serde_json::Value,
    expected: serde_json::Value,
}

#[test]
fn agent_avatars_match_shared_typescript_fixture() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/ui-contracts/agents/agent-avatar.cases.json");
    let fixture: AgentAvatarFixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read fixture"))
            .expect("parse fixture");

    assert_eq!(fixture.version, 1);
    assert!(!fixture.cases.is_empty());

    for case in fixture.cases {
        let actual = match case.operation.as_str() {
            "derive" => agent_avatar_for_id(
                case.input
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            ),
            "presentation" => agent_avatar_presentation(
                case.input
                    .get("color")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                case.input
                    .get("shape")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                case.input
                    .get("state")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
                case.input
                    .get("animated")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
            ),
            "state" => serde_json::Value::String(
                agent_avatar_state(
                    case.input
                        .get("activity")
                        .filter(|value| !value.is_null())
                        .and_then(serde_json::Value::as_str),
                    case.input
                        .get("archived")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                )
                .to_string(),
            ),
            "face-profile" => agent_avatar_face_profile(
                case.input
                    .get("face")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            ),
            "drawn-face" => serde_json::Value::String(
                agent_avatar_drawn_face(
                    case.input
                        .get("face")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                    case.input
                        .get("seed")
                        .filter(|value| !value.is_null())
                        .and_then(serde_json::Value::as_str),
                )
                .to_string(),
            ),
            "member" => member_avatar(case.input.get("member").unwrap_or(&serde_json::Value::Null)),
            operation => panic!("unknown operation {operation}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}
