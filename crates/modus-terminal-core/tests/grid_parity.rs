//! Fixture shared with `apps/desktop/src/main/terminal/terminal-grid-parity.test.ts`.
//! Expected values are produced by the current `@xterm/headless` implementation.

use modus_terminal_core::grid::TerminalGrid;
use serde_json::Value;

fn fixture() -> Value {
    let path = format!(
        "{}/tests/fixtures/terminal-grid.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn terminal_grid_matches_xterm_projection_fixtures() {
    for case in fixture()["cases"].as_array().unwrap() {
        let mut grid = TerminalGrid::new(
            case["cols"].as_u64().unwrap() as usize,
            case["rows"].as_u64().unwrap() as usize,
        );
        for op in case["ops"].as_array().unwrap() {
            if let Some(write) = op.get("write").and_then(Value::as_str) {
                grid.write(write);
            } else {
                let resize = &op["resize"];
                grid.resize(
                    resize["cols"].as_u64().unwrap() as usize,
                    resize["rows"].as_u64().unwrap() as usize,
                );
            }
        }
        let expected = &case["expected"];
        assert_eq!(
            grid.scrollback(),
            expected["scrollback"].as_str().unwrap(),
            "{} scrollback",
            case["name"]
        );
        assert_eq!(
            grid.produced(),
            expected["produced"].as_u64().unwrap(),
            "{} produced",
            case["name"]
        );
        assert_eq!(
            grid.screen(),
            expected["screen"].as_str().unwrap(),
            "{} screen",
            case["name"]
        );
        assert_eq!(
            grid.render(),
            expected["render"].as_str().unwrap(),
            "{} render",
            case["name"]
        );
    }
}
