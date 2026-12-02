use serde_json::Value;

#[test]
fn reverse_endpoint_matches_typescript_fixture() {
    let path = format!(
        "{}/tests/fixtures/reverse-endpoint.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        assert_eq!(
            modus_terminal_core::reverse_endpoint::terminal_reverse_endpoint_from_env(
                case["portValue"].as_str(),
                case["token"].as_str(),
            ),
            case["expected"],
            "{case}"
        );
    }
}
