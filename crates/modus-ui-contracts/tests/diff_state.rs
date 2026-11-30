use modus_ui_contracts::{
    prune_expanded_keys, prune_record_keys, split_diff_path, toggle_expanded_key,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    toggle: Vec<ToggleCase>,
    #[serde(rename = "pruneExpanded")]
    prune_expanded: Vec<PruneExpandedCase>,
    #[serde(rename = "pruneRecord")]
    prune_record: Vec<PruneRecordCase>,
    #[serde(rename = "splitPath")]
    split_path: Vec<SplitPathCase>,
}

#[derive(Deserialize)]
struct ToggleCase {
    name: String,
    input: Vec<String>,
    key: String,
    expected: Vec<String>,
}

#[derive(Deserialize)]
struct PruneExpandedCase {
    name: String,
    input: Vec<String>,
    valid: Vec<String>,
    expected: Vec<String>,
}

#[derive(Deserialize)]
struct PruneRecordCase {
    name: String,
    input: Value,
    valid: Vec<String>,
    expected: Value,
}

#[derive(Deserialize)]
struct SplitPathExpected {
    dir: String,
    name: String,
}

#[derive(Deserialize)]
struct SplitPathCase {
    name: String,
    input: String,
    expected: SplitPathExpected,
}

#[test]
fn diff_state_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/diff-state.cases.json"
    ))
    .unwrap();
    for case in fixture.toggle {
        assert_eq!(
            toggle_expanded_key(&case.input, &case.key),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.prune_expanded {
        assert_eq!(
            prune_expanded_keys(&case.input, &case.valid),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.prune_record {
        assert_eq!(
            prune_record_keys(&case.input, &case.valid),
            case.expected,
            "{}",
            case.name
        );
    }
    for case in fixture.split_path {
        assert_eq!(
            split_diff_path(&case.input),
            (case.expected.dir, case.expected.name),
            "{}",
            case.name
        );
    }
}
