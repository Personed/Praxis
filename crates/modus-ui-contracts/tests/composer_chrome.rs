use modus_ui_contracts::{
    ContextTokenView, QueuedPromptItem, QueuedPromptRow, context_token_remove_label,
    context_token_view, queued_attachments_label, queued_prompt_rows,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    version: u32,
    context_token_cases: Vec<ContextTokenCase>,
    queue_cases: Vec<QueueCase>,
}

#[derive(Deserialize)]
struct ContextTokenCase {
    name: String,
    item: Value,
    expected: ContextTokenView,
}

#[derive(Deserialize)]
struct QueueCase {
    name: String,
    items: Vec<QueuedPromptItem>,
    expected: Option<Vec<QueuedPromptRow>>,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/composer/composer-chrome.cases.json"
    ))
    .unwrap()
}

#[test]
fn composer_chrome_matches_typescript_fixture() {
    let fixture = fixture();
    assert_eq!(fixture.version, 1);
    for case in fixture.context_token_cases {
        assert_eq!(
            context_token_view(&case.item),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.queue_cases {
        assert_eq!(
            queued_prompt_rows(&case.items),
            case.expected,
            "{}",
            case.name
        );
    }
}

#[test]
fn composer_chrome_labels() {
    assert_eq!(context_token_remove_label("lib/"), "Remove lib/");
    assert_eq!(queued_attachments_label(0), None);
    assert_eq!(queued_attachments_label(1).as_deref(), Some("1 image"));
    assert_eq!(queued_attachments_label(3).as_deref(), Some("3 images"));
}
