use modus_browser_core::renderer_csp::decide_renderer_csp;

#[test]
fn current_tauri_renderer_csp_satisfies_reference_decision() {
    let config_path = format!(
        "{}/../../apps/desktop/src-tauri/tauri.conf.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let config: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(config_path).unwrap()).unwrap();
    let csp = config["app"]["security"]["csp"].as_str().unwrap();
    let decision = decide_renderer_csp(csp);
    assert!(decision.allowed, "{decision:?}");
    for (original, weakened) in [
        ("script-src 'self'", "script-src 'self' 'unsafe-eval'"),
        ("frame-src 'self'", "frame-src 'self' https:"),
    ] {
        assert!(!decide_renderer_csp(&csp.replace(original, weakened)).allowed);
    }
}

#[test]
fn renderer_csp_negative_vectors_fail_closed() {
    for (name, csp) in [
        ("missing", ""),
        (
            "unsafe-inline-script",
            "default-src 'self'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'",
        ),
        (
            "remote-script",
            "default-src 'self'; script-src 'self' https://evil.example; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'",
        ),
        (
            "localhost-wildcard",
            "default-src 'self'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self' ipc: http://ipc.localhost http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*'",
        ),
        (
            "form-open",
            "default-src 'self'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'",
        ),
    ] {
        assert!(!decide_renderer_csp(csp).allowed, "{name}");
    }
}
