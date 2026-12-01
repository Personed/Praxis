use super::*;
use crate::contracts::TerminalOrigin;

fn info(id: &str, origin: TerminalOrigin) -> TerminalInfo {
    TerminalInfo {
        id: id.into(),
        workspace_id: "w".into(),
        cwd: "/repo".into(),
        shell: "/bin/zsh".into(),
        cols: 80,
        rows: 24,
        status: TerminalStatus::Running,
        origin,
        started_at: format!("2026-01-01T00:00:00.{id:0>3}Z"),
        command: None,
        title: None,
        session_id: None,
        run_id: None,
        pid: None,
        exit_code: None,
        ended_at: None,
    }
}

fn agent(id: &str, session: &str, command: &str) -> TerminalInfo {
    TerminalInfo {
        session_id: Some(session.into()),
        command: Some(command.into()),
        ..info(id, TerminalOrigin::Agent)
    }
}

fn data(id: &str, text: &str) -> HostEvent {
    HostEvent::Data {
        id: id.into(),
        data: text.into(),
    }
}

#[test]
fn insert_emits_created_and_lists_in_insertion_order() {
    let mut registry = TerminalRegistry::default();
    let effects = registry.insert(info("b", TerminalOrigin::User));
    assert!(effects.managed_process_changed);
    assert_eq!(
        effects.events,
        vec![TerminalEvent::Created {
            terminal: Box::new(info("b", TerminalOrigin::User))
        }]
    );
    registry.insert(info("a", TerminalOrigin::User));
    let ids: Vec<String> = registry.list().into_iter().map(|info| info.id).collect();
    assert_eq!(ids, ["b", "a"]);
}

#[test]
fn transcript_strips_ansi_and_crlf_without_terminal_width_reflow() {
    let mut registry = TerminalRegistry::default();
    registry.insert(info("t", TerminalOrigin::User));
    registry.apply_host_event(
        data(
            "t",
            "\u{1b}[31mecho TERM_CONTEXT_MARKER_741\u{1b}[0m\r\nTERM_CONTEXT_MARKER_741\r\n",
        ),
        "now",
    );
    assert_eq!(
        registry.transcript("t").as_deref(),
        Some("echo TERM_CONTEXT_MARKER_741\nTERM_CONTEXT_MARKER_741\n")
    );
}

#[test]
fn host_events_map_to_renderer_events() {
    let mut registry = TerminalRegistry::default();
    registry.insert(info("t", TerminalOrigin::User));
    registry.apply_host_event(
        HostEvent::Spawned {
            id: "t".into(),
            pid: Some(42),
        },
        "now",
    );
    assert_eq!(registry.get("t").unwrap().info.pid, Some(42));

    let effects = registry.apply_host_event(data("t", "hé\n"), "now");
    assert_eq!(effects.data_changed, ["t"]);
    assert_eq!(registry.get("t").unwrap().produced, 4);

    let unknown = registry.apply_host_event(data("ghost", "x"), "now");
    assert!(unknown.data_changed.is_empty());
    assert_eq!(
        unknown.events,
        vec![TerminalEvent::Data {
            terminal_id: "ghost".into(),
            data: "x".into()
        }]
    );

    let error = registry.apply_host_event(
        HostEvent::Error {
            id: Some("t".into()),
            message: "boom".into(),
        },
        "now",
    );
    assert_eq!(
        error.events,
        vec![TerminalEvent::Data {
            terminal_id: "t".into(),
            data: "\r\n[pty-host error] boom\r\n".into()
        }]
    );
    assert_eq!(
        registry.apply_host_event(
            HostEvent::Error {
                id: None,
                message: "x".into()
            },
            "now"
        ),
        Effects::default()
    );

    let exit = registry.apply_host_event(
        HostEvent::Exit {
            id: "t".into(),
            exit_code: None,
        },
        "2026-01-02T00:00:00.000Z",
    );
    assert_eq!(
        exit.events,
        vec![TerminalEvent::Exit {
            terminal_id: "t".into(),
            exit_code: 0,
            signal: None
        }]
    );
    assert_eq!(exit.exited, ["t"]);
    assert!(exit.managed_process_changed);
    let record = registry.get("t").unwrap();
    assert_eq!(record.info.status, TerminalStatus::Exited);
    assert_eq!(record.info.exit_code, Some(0));
    assert_eq!(
        record.info.ended_at.as_deref(),
        Some("2026-01-02T00:00:00.000Z")
    );

    let again = registry.apply_host_event(
        HostEvent::Exit {
            id: "t".into(),
            exit_code: Some(3),
        },
        "later",
    );
    assert_eq!(again.events.len(), 1);
    assert!(again.exited.is_empty());
    assert!(!again.managed_process_changed);
    assert_eq!(registry.get("t").unwrap().info.exit_code, Some(0));
}

#[test]
fn exited_terminals_reject_input_and_resize() {
    let mut registry = TerminalRegistry::default();
    registry.insert(info("t", TerminalOrigin::User));
    assert!(registry.resize("t", 100, 40));
    assert_eq!(registry.get("t").unwrap().info.cols, 100);
    assert!(registry.accepts_input("t"));
    registry.apply_host_event(
        HostEvent::Exit {
            id: "t".into(),
            exit_code: Some(2),
        },
        "now",
    );
    assert!(!registry.accepts_input("t"));
    assert!(!registry.should_kill("t"));
    assert!(!registry.resize("t", 120, 40));
    assert_eq!(registry.remove("t"), Some(false));
    assert_eq!(registry.remove("t"), None);
}

#[test]
fn prunes_oldest_exited_beyond_retention_cap() {
    let mut registry = TerminalRegistry::default();
    for index in 0..=MAX_EXITED_RETAINED {
        let id = format!("{index:02}");
        registry.insert(info(&id, TerminalOrigin::Agent));
        let effects = registry.apply_host_event(
            HostEvent::Exit {
                id: id.clone(),
                exit_code: Some(0),
            },
            &format!("2026-01-01T00:00:{index:02}.000Z"),
        );
        assert_eq!(effects.exited_infos.len(), 1);
        assert_eq!(effects.exited_infos[0].id, id);
        assert_eq!(effects.exited_infos[0].exit_code, Some(0));
        if index == MAX_EXITED_RETAINED {
            assert_eq!(effects.pruned, ["00"]);
            assert_eq!(effects.pruned_infos.len(), 1);
            assert_eq!(effects.pruned_infos[0].id, "00");
            assert_eq!(effects.pruned_infos[0].workspace_id, "w");
        } else {
            assert!(effects.pruned.is_empty());
            assert!(effects.pruned_infos.is_empty());
        }
    }
    registry.insert(info("live", TerminalOrigin::User));
    assert!(registry.get("00").is_none());
    assert_eq!(registry.list().len(), MAX_EXITED_RETAINED + 1);
}

#[test]
fn host_exit_fails_every_running_terminal() {
    let mut registry = TerminalRegistry::default();
    registry.insert(info("a", TerminalOrigin::User));
    registry.insert(info("b", TerminalOrigin::Agent));
    registry.apply_host_event(
        HostEvent::Exit {
            id: "a".into(),
            exit_code: Some(0),
        },
        "now",
    );
    let effects = registry.host_exited("later");
    assert_eq!(
        effects.events,
        vec![TerminalEvent::Exit {
            terminal_id: "b".into(),
            exit_code: 1,
            signal: None
        }]
    );
    assert_eq!(registry.get("b").unwrap().info.exit_code, Some(1));
}

#[test]
fn reuse_lookups_match_typescript_predicates() {
    let mut registry = TerminalRegistry::default();
    registry.insert(agent("x", "s1", "npm  run\tdev"));
    registry.insert(info("u", TerminalOrigin::User));
    assert_eq!(
        registry
            .find_reusable_background(Some("s1"), "/repo", " npm run dev ")
            .map(|record| record.info.id.as_str()),
        Some("x")
    );
    assert!(
        registry
            .find_reusable_background(Some("s2"), "/repo", "npm run dev")
            .is_none()
    );
    assert!(
        registry
            .find_reusable_background(None, "/repo", "npm run dev")
            .is_none()
    );
    assert_eq!(
        registry
            .find_running_user_terminal("w", "/repo")
            .map(|info| info.id.as_str()),
        Some("u")
    );
    assert!(registry.find_running_user_terminal("w", "/other").is_none());
}

#[test]
fn reads_are_incremental_byte_cursors_without_ansi() {
    let mut registry = TerminalRegistry::default();
    registry.insert(agent("t", "s", "build"));
    registry.apply_host_event(data("t", "\u{1b}[32mok\u{1b}[0m\n"), "now");
    let first = registry.read("t", None, None).unwrap();
    assert_eq!(first.output, "ok\n");
    assert_eq!(first.cursor, 12);
    assert!(!first.truncated);
    assert!(registry.read_needs_wait("t", 12));
    registry.apply_host_event(data("t", "next"), "now");
    assert!(!registry.read_needs_wait("t", 12));
    let second = registry.read("t", Some(12), None).unwrap();
    assert_eq!(second.output, "next");
    assert_eq!(second.cursor, 16);
    assert!(registry.read("missing", None, None).is_none());
    let json = serde_json::to_value(&second).unwrap();
    assert_eq!(json["terminalId"], "t");
    assert_eq!(json["command"], "build");
    assert!(json.get("pid").is_none());
}

#[test]
fn output_buffer_is_capped_but_cursor_keeps_counting() {
    let mut registry = TerminalRegistry::default();
    registry.insert(info("t", TerminalOrigin::User));
    let chunk = format!("{}\n", "x".repeat(1023));
    for _ in 0..1100 {
        registry.apply_host_event(data("t", &chunk), "now");
    }
    let record = registry.get("t").unwrap();
    assert_eq!(record.produced, 1024 * 1100);
    assert!(record.output.len() <= MAX_AGENT_OUTPUT_BYTES);
    let read = registry.read("t", Some(0), Some(10)).unwrap();
    assert!(read.truncated);
}

#[test]
fn summarizes_session_scoped_terminals() {
    let mut registry = TerminalRegistry::default();
    registry.insert(agent("2", "s1", "npm run dev"));
    registry.insert(info("1", TerminalOrigin::User));
    registry.insert(agent("3", "s2", "other"));
    registry.apply_host_event(
        HostEvent::Spawned {
            id: "2".into(),
            pid: Some(7),
        },
        "now",
    );
    registry.apply_host_event(
        HostEvent::Exit {
            id: "1".into(),
            exit_code: Some(130),
        },
        "now",
    );
    let summary = registry.summarize(Some("s1"), Some("w"), |id| {
        if id == "2" {
            "  first\n  ready on 5173  \n\n".into()
        } else {
            String::new()
        }
    });
    assert_eq!(
        summary,
        "- 1 [exited 130] /bin/zsh (interactive)\n- 2 [running, pid 7] npm run dev → ready on 5173"
    );
    assert_eq!(
        TerminalRegistry::default().summarize(None, None, |_| String::new()),
        ""
    );
}
