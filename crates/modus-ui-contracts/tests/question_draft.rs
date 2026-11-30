use modus_ui_contracts::{initial_question_draft, question_kind};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    question: Value,
    kind: String,
    draft: Value,
}

#[test]
fn question_card_draft_matches_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/question-card-draft.cases.json"
    ))
    .unwrap();
    for case in fixture.cases {
        assert_eq!(question_kind(&case.question), case.kind, "{}", case.name);
        assert_eq!(
            initial_question_draft(&case.question),
            case.draft,
            "{}",
            case.name
        );
    }
}
