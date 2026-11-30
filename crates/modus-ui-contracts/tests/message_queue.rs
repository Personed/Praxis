use modus_ui_contracts::{
    MESSAGE_QUEUE_EMPTY_LABEL, MessageQueueRow, QueuedMessage, message_queue_rows,
    move_queued_message, queued_message_labels,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    version: u32,
    empty_label: String,
    row_cases: Vec<RowCase>,
    move_cases: Vec<MoveCase>,
}

#[derive(Deserialize)]
struct RowCase {
    name: String,
    items: Vec<QueuedMessage>,
    expected: Vec<MessageQueueRow>,
}

#[derive(Deserialize)]
struct MoveCase {
    name: String,
    ids: Vec<String>,
    index: usize,
    direction: i64,
    expected: Option<Vec<String>>,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/composer/message-queue.cases.json"
    ))
    .unwrap()
}

#[test]
fn message_queue_matches_typescript_fixture() {
    let fixture = fixture();
    assert_eq!(fixture.version, 1);
    assert_eq!(MESSAGE_QUEUE_EMPTY_LABEL, fixture.empty_label);
    for case in fixture.row_cases {
        assert_eq!(
            message_queue_rows(&case.items),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.move_cases {
        assert_eq!(
            move_queued_message(&case.ids, case.index, case.direction),
            case.expected,
            "{}",
            case.name
        );
    }
}

#[test]
fn message_queue_labels_and_extreme_moves() {
    let labels = queued_message_labels("Hi");
    assert_eq!(labels.remove_label, "Remove queued message: Hi");
    assert_eq!(labels.reorder_label, "Reorder message: Hi");
    assert_eq!(labels.more_actions_label, "Mais ações para: Hi");
    assert_eq!(move_queued_message(&[1, 2], 1, i64::MAX), None);
    assert_eq!(move_queued_message(&[1, 2], 0, i64::MIN), None);
    assert_eq!(move_queued_message::<u8>(&[], 0, 0), None);
}
