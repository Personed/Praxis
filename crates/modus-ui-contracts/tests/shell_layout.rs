use modus_ui_contracts::{
    APP_RAIL_WIDTH, NAV_RAIL_COLLAPSED_WIDTH, NAV_RAIL_EXPANDED_WIDTH, NavRailInput, NavRailLayout,
    SIDEBAR_PINNED_KEY, app_sidebar_reserved_width, nav_rail_layout, parse_sidebar_pinned,
    serialize_sidebar_pinned,
};
use serde::Deserialize;
use serde_json::Value;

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

#[test]
fn shell_layout_matches_shared_typescript_fixture() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../apps/desktop/ui-contracts/agent/shell-layout.cases.json"
    ))
    .unwrap();
    assert_eq!(fixture.version, 1);
    assert_eq!(fixture.cases.len(), 21);
    for case in fixture.cases {
        let input = &case.input;
        let actual = match case.operation.as_str() {
            "reservedWidth" => Value::from(app_sidebar_reserved_width(
                input["pinned"].as_bool().unwrap(),
            )),
            "readPinned" => Value::Bool(parse_sidebar_pinned(input["stored"].as_str())),
            "writePinned" => {
                Value::from(serialize_sidebar_pinned(input["pinned"].as_bool().unwrap()))
            }
            "navRail" => {
                let input: NavRailInput = serde_json::from_value(input.clone()).unwrap();
                serde_json::to_value(nav_rail_layout(input)).unwrap()
            }
            other => panic!("unknown operation {other}"),
        };
        assert_eq!(actual, case.expected, "{}", case.name);
    }
}

#[test]
fn shell_layout_constants_match_renderer() {
    assert_eq!(APP_RAIL_WIDTH, 68);
    assert_eq!(NAV_RAIL_COLLAPSED_WIDTH, 60);
    assert_eq!(NAV_RAIL_EXPANDED_WIDTH, 300);
    assert_eq!(SIDEBAR_PINNED_KEY, "modus.sidebar.pinned");
}

#[test]
fn nav_rail_input_defaults_to_an_idle_unpinned_rail() {
    let input: NavRailInput = serde_json::from_str("{}").unwrap();
    assert_eq!(
        nav_rail_layout(input),
        NavRailLayout {
            nav_mounted: true,
            expanded: false,
            overlay: false,
            floating: true,
            width: NAV_RAIL_COLLAPSED_WIDTH,
        }
    );
}
