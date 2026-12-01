use modus_ui_contracts::{
    append_composer_images, clamp_slash_active_index, composer_image_data_url_payload,
    composer_image_file_name, composer_images_to_attachments, edited_composer_image_name,
    is_accepted_composer_image_file, is_mention_category_root, is_model_run_active_error,
    mention_editor_parts_snapshot, mention_editor_seed_nodes, mention_editor_seed_snapshot,
    mention_editor_snapshot, mention_replace_start, mention_search_request, mention_text_position,
    prompt_bar_models, read_mention_editor_nodes, remove_composer_image, saved_session_effort,
    session_model_save_request, session_model_selectors_state, should_reseed_mention_editor,
    update_composer_image,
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

fn s<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key].as_str().unwrap_or("")
}

fn list<'a>(input: &'a Value, key: &str) -> &'a [Value] {
    input[key].as_array().map_or(&[], Vec::as_slice)
}

fn n(input: &Value, key: &str) -> i64 {
    input[key].as_i64().expect("integer")
}

fn run(operation: &str, input: &Value) -> Value {
    match operation {
        "imageAccepted" => json!(is_accepted_composer_image_file(
            s(&input["file"], "type"),
            input["file"]["size"].as_u64().expect("size"),
        )),
        "imageFileName" => json!(composer_image_file_name(s(input, "name"))),
        "appendImages" => json!(append_composer_images(
            list(input, "current"),
            list(input, "accepted")
        )),
        "removeImage" => json!(remove_composer_image(
            list(input, "current"),
            s(input, "id")
        )),
        "editedName" => json!(edited_composer_image_name(s(input, "name"))),
        "updateImage" => json!(update_composer_image(
            list(input, "current"),
            s(input, "id"),
            s(input, "dataUrl"),
            input["mimeType"].as_str(),
        )),
        "dataUrlPayload" => json!(composer_image_data_url_payload(s(input, "dataUrl"))),
        "imagesToAttachments" => json!(composer_images_to_attachments(list(input, "images"))),
        "promptBarModels" => json!(prompt_bar_models(list(input, "models"))),
        "selectorsState" => session_model_selectors_state(input),
        "saveRequest" => session_model_save_request(
            s(input, "sessionId"),
            s(input, "model"),
            input["thinkingVariant"].as_str(),
        ),
        "savedEffort" => saved_session_effort(
            s(input, "sessionId"),
            s(input, "model"),
            input["thinkingVariant"].as_str(),
        )
        .unwrap_or(Value::Null),
        "runActiveError" => json!(is_model_run_active_error(s(input, "message"))),
        "readNodes" => read_mention_editor_nodes(list(input, "nodes")),
        "snapshot" => json!(mention_editor_snapshot(
            s(input, "text"),
            list(input, "items"),
            list(input, "skills")
        )),
        "partsSnapshot" => json!(mention_editor_parts_snapshot(list(input, "parts"))),
        "seedSnapshot" => json!(mention_editor_seed_snapshot(input)),
        "shouldReseed" => json!(should_reseed_mention_editor(
            s(input, "next"),
            s(input, "last"),
            s(input, "lastParts")
        )),
        "seedNodes" => json!(mention_editor_seed_nodes(input)),
        "replaceStart" => json!(mention_replace_start(
            n(input, "textBeforeCaretLength"),
            n(input, "replaceLen")
        )),
        "textPosition" => {
            let lengths: Vec<i64> = list(input, "lengths")
                .iter()
                .map(|length| length.as_i64().expect("length"))
                .collect();
            mention_text_position(&lengths, n(input, "target")).map_or(
                Value::Null,
                |(index, offset)| json!({ "index": index, "offset": offset }),
            )
        }
        "mentionSearch" => mention_search_request(input).unwrap_or(Value::Null),
        "categoryRoot" => json!(is_mention_category_root(
            s(input, "view"),
            s(input, "query")
        )),
        "slashIndex" => json!(clamp_slash_active_index(
            n(input, "index"),
            n(input, "count")
        )),
        other => panic!("unknown operation {other}"),
    }
}

#[test]
fn composer_models_match_shared_typescript_fixture() {
    let raw =
        include_str!("../../../apps/desktop/ui-contracts/composer/composer-models.cases.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid fixture");
    assert_eq!(fixture.version, 1);
    assert_eq!(fixture.cases.len(), 61);
    for case in fixture.cases {
        assert_eq!(
            run(&case.operation, &case.input),
            case.expected,
            "{}",
            case.name
        );
    }
}
