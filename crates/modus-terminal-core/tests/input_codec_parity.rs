use modus_terminal_core::input_codec::TerminalInputCodec;
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    chunks: Vec<Vec<u16>>,
    emitted: Vec<String>,
    flush: String,
}

#[test]
fn terminal_input_codec_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/terminal-input-codec.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    assert_eq!(fixture.cases.len(), 7);
    for case in fixture.cases {
        let mut codec = TerminalInputCodec::default();
        let emitted = case
            .chunks
            .iter()
            .map(|chunk| codec.encode_units(chunk))
            .collect::<Vec<_>>();
        assert_eq!(emitted, case.emitted, "{}", case.name);
        assert_eq!(codec.flush(), case.flush, "{} flush", case.name);
    }
}
