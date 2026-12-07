use std::io::Write;

fn main() {
    let token = std::env::var("MODUS_CDP_POLICY_HARNESS_TOKEN")
        .expect("MODUS_CDP_POLICY_HARNESS_TOKEN is required");
    let server = modus_browser_policy_rpc::start_cdp_policy_reverse_rpc(token)
        .expect("start CDP policy reverse RPC harness");
    println!("{}", server.addr().port());
    let _ = std::io::stdout().flush();
    std::mem::forget(server);
    loop {
        std::thread::park();
    }
}
