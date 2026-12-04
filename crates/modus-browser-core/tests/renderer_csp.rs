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
            "default-src 'self'; script-src 'self' 'unsafe-eval' https://evil.example; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'",
        ),
        (
            "form-open",
            "default-src 'self'; script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'",
        ),
    ] {
        assert!(!decide_renderer_csp(csp).allowed, "{name}");
    }
}
