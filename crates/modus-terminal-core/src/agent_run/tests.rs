use super::*;
use crate::contracts::TerminalOrigin;

fn info() -> TerminalInfo {
    TerminalInfo {
        id: "t1".into(),
        workspace_id: "w".into(),
        cwd: "/r".into(),
        shell: "/bin/zsh".into(),
        cols: 120,
        rows: 30,
        status: TerminalStatus::Running,
        origin: TerminalOrigin::Agent,
        started_at: "2026-01-01T00:00:00.000Z".into(),
        command: None,
        title: None,
        session_id: None,
        run_id: None,
        pid: Some(42),
        exit_code: None,
        ended_at: None,
    }
}

fn snapshot<'a>(info: &'a TerminalInfo, rendered: &'a str) -> RunSnapshot<'a> {
    RunSnapshot {
        info,
        rendered,
        produced: 7,
        background: true,
        output_bytes: None,
        duration_ms: 12,
    }
}

#[test]
fn clamps_yields_like_typescript() {
    assert_eq!(command_yield_ms(None), 10_000);
    assert_eq!(command_yield_ms(Some(1)), 250);
    assert_eq!(command_yield_ms(Some(90_000)), 30_000);
    assert_eq!(background_yield_ms(None), 2_500);
    assert_eq!(background_yield_ms(Some(0)), 500);
    assert_eq!(background_yield_ms(Some(31_000)), 30_000);
    assert_eq!(read_yield_ms(None), 5_000);
    assert_eq!(read_yield_ms(Some(-5)), 0);
    assert_eq!(read_yield_ms(Some(40_000)), 30_000);
}

#[test]
fn ready_probes_follow_evaluate_order() {
    let ready: ReadyWhen =
        serde_json::from_str(r#"{"httpUrl":"http://x/","port":5173,"log":"ready"}"#).unwrap();
    let signals: Vec<String> = ready.probes().iter().map(ReadyProbe::signal).collect();
    assert_eq!(
        signals,
        [
            "log matched /ready/",
            "port 5173 is accepting connections",
            "http://x/ returned a successful response",
        ]
    );
    let empty: ReadyWhen = serde_json::from_str(r#"{"log":"","httpUrl":""}"#).unwrap();
    assert!(empty.probes().is_empty());
}

#[test]
fn ready_log_matches_javascript_regexp() {
    // Expectations captured from `new RegExp(pattern, "i").test(output)` in Node.
    let cases = [
        ("VITE v5 ready in 312 ms", "ready in \\d+ ms", true),
        ("  Local:   http://localhost:5173/", "local:\\s+http", true),
        ("boot", "(", false),
        ("listening on port 3000", "(?<=port )\\d{4}$", true),
        ("Server STARTED", "^server (?<s>started)$", true),
        ("x", "[z-a]", false),
        ("ÉCOLE", "école", true),
        ("a\nready", "^ready", false),
        ("", "", false),
        ("abc", "\\d*", true),
    ];
    for (output, pattern, expected) in cases {
        assert_eq!(matches_ready_log(output, pattern), expected, "{pattern:?}");
    }
}

#[test]
fn reuse_keys_collapse_js_whitespace() {
    use crate::text::collapse_whitespace;
    assert_eq!(collapse_whitespace("a \t\n b  c "), "a b c");
    assert_eq!(collapse_whitespace("\u{a0}x\u{3000}y\u{feff}"), "x y");
    assert_eq!(collapse_whitespace("x\u{85}y"), "x\u{85}y");
}

#[test]
fn run_result_wire_shapes() {
    let info = info();
    let ready = run_result(
        snapshot(&info, "hello"),
        RunExtras::background(
            BackgroundOutcome::Ready("port 1 is accepting connections".into()),
            Some(1),
        ),
    );
    assert_eq!(
        serde_json::to_string(&ready).unwrap(),
        r#"{"terminalId":"t1","status":"running","background":true,"timedOut":false,"output":"hello","truncated":false,"cursor":7,"durationMs":12,"pid":42,"portInUse":1,"alive":true,"ready":true,"readySignal":"port 1 is accepting connections"}"#
    );
    let not_ready = run_result(
        snapshot(&info, ""),
        RunExtras::background(BackgroundOutcome::AliveNotReady, None),
    );
    assert_eq!(
        (not_ready.alive, not_ready.ready),
        (Some(true), Some(false))
    );
    let alive = run_result(
        snapshot(&info, ""),
        RunExtras::background(BackgroundOutcome::Alive, None),
    );
    assert_eq!((alive.alive, alive.ready), (Some(true), None));
    let reused = run_result(snapshot(&info, ""), RunExtras::reused());
    assert_eq!((reused.alive, reused.reused), (Some(true), Some(true)));

    let mut exited = info.clone();
    exited.status = TerminalStatus::Exited;
    exited.exit_code = Some(1);
    exited.pid = None;
    let mut fg = snapshot(&exited, "0123456789");
    fg.background = false;
    fg.output_bytes = Some(4);
    let result = run_result(fg, RunExtras::foreground(true));
    assert_eq!(
        serde_json::to_string(&result).unwrap(),
        r#"{"terminalId":"t1","status":"exited","background":false,"timedOut":true,"exitCode":1,"output":"6789","truncated":true,"cursor":7,"durationMs":12}"#
    );
    let gone = run_result(
        snapshot(&exited, ""),
        RunExtras::background(BackgroundOutcome::Exited, None),
    );
    assert_eq!(gone.alive, None);
}

#[test]
fn formats_elapsed_like_shared_helper() {
    assert_eq!(format_elapsed(45_999.0), "45s");
    assert_eq!(format_elapsed(147_000.0), "2m 27s");
    assert_eq!(format_elapsed(3_900_000.0), "1h 5m");
    assert_eq!(format_elapsed(-1.0), "0s");
    assert_eq!(format_elapsed(f64::NAN), "0s");
}
