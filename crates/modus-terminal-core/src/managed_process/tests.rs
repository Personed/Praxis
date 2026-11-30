use super::*;
use serde_json::json;

fn terminal(id: &str, origin: TerminalOrigin) -> TerminalInfo {
    TerminalInfo {
        id: id.into(),
        workspace_id: "w".into(),
        cwd: "/r".into(),
        shell: "C:\\Program Files\\PowerShell\\7\\pwsh.EXE".into(),
        cols: 80,
        rows: 24,
        status: TerminalStatus::Running,
        origin,
        started_at: format!("2026-01-01T00:00:0{id}.000Z"),
        command: None,
        title: None,
        session_id: None,
        run_id: None,
        pid: None,
        exit_code: None,
        ended_at: None,
    }
}

fn app(id: &str) -> AppProcessSummary {
    AppProcessSummary {
        id: id.into(),
        pid: 9,
        name: "Calculator".into(),
        window_title: Some("Calc".into()),
        workspace_id: None,
        session_id: Some("s".into()),
        run_id: Some("r".into()),
        started_at: format!("2026-01-01T00:00:0{id}.000Z"),
        status: TerminalStatus::Running,
    }
}

#[test]
fn labels_match_typescript() {
    assert_eq!(shell_name("/bin/zsh"), "zsh");
    assert_eq!(shell_name("C:\\Windows\\cmd.exe"), "cmd");
    assert_eq!(shell_name("dir/"), "dir");
    assert_eq!(shell_name(".exe"), ".exe");
    let mut info = terminal("1", TerminalOrigin::User);
    info.command = Some("npm test".into());
    assert_eq!(terminal_label(&info), "pwsh");
    info.origin = TerminalOrigin::Agent;
    assert_eq!(terminal_label(&info), "npm test");
    info.title = Some("tests".into());
    assert_eq!(terminal_label(&info), "tests");
}

#[test]
fn managed_process_wire_shapes() {
    let mut info = terminal("1", TerminalOrigin::User);
    info.pid = Some(5);
    info.exit_code = Some(0);
    assert_eq!(
        serde_json::to_string(&terminal_to_managed(&info)).unwrap(),
        r#"{"id":"1","kind":"terminal","origin":"user","workspaceId":"w","label":"pwsh","status":"running","startedAt":"2026-01-01T00:00:01.000Z","pid":5,"exitCode":0}"#
    );
    assert_eq!(
        serde_json::to_string(&app_to_managed(&app("2"))).unwrap(),
        r#"{"id":"2","kind":"app","origin":"agent","sessionId":"s","runId":"r","label":"Calculator","status":"running","startedAt":"2026-01-01T00:00:02.000Z","pid":9,"windowTitle":"Calc"}"#
    );
}

#[test]
fn selects_by_scope_run_and_origin() {
    let mut agent = terminal("3", TerminalOrigin::Agent);
    agent.session_id = Some("s".into());
    let all = vec![
        terminal_to_managed(&agent),
        app_to_managed(&app("2")),
        terminal_to_managed(&terminal("1", TerminalOrigin::User)),
    ];
    let ids = |query: ManagedProcessQuery| -> Vec<String> {
        select_managed_processes(all.clone(), &query)
            .into_iter()
            .map(|process| process.id)
            .collect()
    };
    let scoped = ManagedProcessQuery {
        workspace_id: Some("w".into()),
        session_id: Some("s".into()),
        ..Default::default()
    };
    assert_eq!(ids(scoped.clone()), ["1", "2", "3"]);
    assert_eq!(
        ids(ManagedProcessQuery {
            origin: Some(TerminalOrigin::Agent),
            ..scoped.clone()
        }),
        ["2", "3"]
    );
    assert_eq!(
        ids(ManagedProcessQuery {
            run_id: Some("r".into()),
            ..scoped
        }),
        ["2"]
    );
    assert!(ids(ManagedProcessQuery::default()).is_empty());
}

#[test]
fn process_inputs_match_zod() {
    let list = |value: Option<Value>| parse_process_list(value.as_ref());
    assert_eq!(
        list(None).unwrap_err(),
        "Invalid IPC payload for process:list: Invalid input: expected object, received undefined"
    );
    assert_eq!(
        list(Some(json!({}))).unwrap(),
        ManagedProcessQuery::default()
    );
    assert_eq!(
        list(Some(
            json!({ "workspaceId": " w ", "sessionId": " s ", "origin": "agent", "x": 1 })
        ))
        .unwrap(),
        ManagedProcessQuery {
            workspace_id: Some("w".into()),
            session_id: Some("s".into()),
            run_id: None,
            origin: Some(TerminalOrigin::Agent),
        }
    );
    assert_eq!(
        list(Some(json!({ "origin": 5 }))).unwrap_err(),
        "Invalid IPC payload for process:list: Invalid option: expected one of \"user\"|\"agent\""
    );
    assert_eq!(
        list(Some(
            json!({ "workspaceId": "", "sessionId": 3, "origin": null })
        ))
        .unwrap_err(),
        "Invalid IPC payload for process:list: Too small: expected string to have >=1 characters, Invalid input: expected string, received number, Invalid option: expected one of \"user\"|\"agent\""
    );
    let kill = |value: Value| parse_process_kill(Some(&value));
    assert_eq!(kill(json!({ "id": " a " })).unwrap(), "a");
    assert_eq!(
        kill(json!({})).unwrap_err(),
        "Invalid IPC payload for process:kill: Invalid input: expected string, received undefined"
    );
    assert_eq!(
        kill(json!({ "id": "" })).unwrap_err(),
        "Invalid IPC payload for process:kill: Too small: expected string to have >=1 characters"
    );
    assert_eq!(
        parse_process_kill(None).unwrap_err(),
        "Invalid IPC payload for process:kill: Invalid input: expected object, received undefined"
    );
}
