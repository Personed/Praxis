mod plugins;

use modus_plugin_core::PluginHost;
use plugins::updater::{
  CAPABILITY_CHECK, CAPABILITY_DISMISS, CAPABILITY_GET_STATE, CAPABILITY_INSTALL,
  CAPABILITY_OPEN_RELEASE, CAPABILITY_RESTART, UPDATE_PLUGIN_ID, UpdaterPlugin,
};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct SidecarState {
  child: Mutex<Option<Child>>,
}

async fn execute_update_capability(
  host: &PluginHost,
  capability: &'static str,
) -> Result<serde_json::Value, String> {
  host
    .registry()
    .execute(capability, serde_json::Value::Null)
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn modus_update_get_state(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_GET_STATE).await
}

#[tauri::command]
async fn modus_update_check(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_CHECK).await
}

#[tauri::command]
async fn modus_update_install(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_INSTALL).await
}

#[tauri::command]
async fn modus_update_dismiss(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_DISMISS).await
}

#[tauri::command]
async fn modus_update_restart(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_RESTART).await
}

#[tauri::command]
async fn modus_update_open_release(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_OPEN_RELEASE).await
}

fn random_token() -> String {
  // 24 random bytes as hex without extra deps: hash several entropy sources.
  use std::collections::hash_map::DefaultHasher;
  use std::hash::{Hash, Hasher};
  let mut out = String::new();
  for i in 0..6 {
    let mut h = DefaultHasher::new();
    std::process::id().hash(&mut h);
    std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .unwrap_or_default()
      .hash(&mut h);
    (i as u64).hash(&mut h);
    std::thread::current().id().hash(&mut h);
    out.push_str(&format!("{:016x}", h.finish()));
  }
  out.truncate(48);
  out
}

/// Packaged layout staged by scripts/stage-bundle-bin.mjs: <resources>/bin holds
/// node + the Rust service binaries, <resources>/sidecar/index.js and
/// <resources>/renderer/ the app files. Returns None in dev.
fn resource_root(app: &tauri::App) -> Option<std::path::PathBuf> {
  use tauri::Manager;
  app.path()
    .resource_dir()
    .ok()
    .filter(|dir| dir.join("sidecar").join("index.js").exists())
}

/// Spawn `node out/sidecar/index.js` and read the `MODUS_RPC_READY <port>` line.
fn spawn_sidecar(app: &tauri::App) -> Result<(Child, u16, String), Box<dyn std::error::Error>> {
  let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
  // src-tauri -> desktop -> apps -> repo root (for service binary lookups like pty-host).
  let repo_root = manifest.join("../../..").canonicalize()?;
  let token = random_token();

  let mut command = if let Some(res) = resource_root(app) {
    let node = res.join("bin").join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut cmd = Command::new(node);
    cmd.arg(res.join("sidecar").join("index.js"))
      .current_dir(&res)
      .env("MODUS_RESOURCES_PATH", &res);
    cmd
  } else {
    let sidecar = manifest.join("../out/sidecar/index.js").canonicalize()?;
    let mut cmd = Command::new("node");
    cmd.arg(&sidecar).current_dir(&repo_root);
    cmd
  };

  let mut child = command
    .env("MODUS_RPC_TOKEN", &token)
    .env("MODUS_RPC_PORT", "0")
    .stdout(Stdio::piped())
    .stderr(Stdio::inherit())
    .spawn()?;

  let mut port = 0u16;
  if let Some(stdout) = child.stdout.take() {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
      line.clear();
      if reader.read_line(&mut line)? == 0 {
        break;
      }
      print!("[sidecar] {}", line);
      if let Some(rest) = line.trim().strip_prefix("MODUS_RPC_READY ") {
        port = rest.trim().parse().unwrap_or(0);
        break;
      }
      if std::time::Instant::now() > deadline {
        break;
      }
    }
    // Keep draining sidecar logs in the background.
    std::thread::spawn(move || {
      let mut l = String::new();
      while reader.read_line(&mut l).map(|n| n > 0).unwrap_or(false) {
        print!("[sidecar] {}", l);
        l.clear();
      }
    });
  }
  if port == 0 {
    return Err("sidecar did not report an RPC port".into());
  }
  Ok((child, port, token))
}

/// Serve the renderer over real HTTP on 127.0.0.1 — the opaque `tauri://`
/// scheme breaks WebSocket and localStorage in WebKitGTK.
fn serve_frontend(app: &tauri::App) -> Result<u16, Box<dyn std::error::Error>> {
  let dist = match resource_root(app) {
    Some(res) => res.join("renderer"),
    None => std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .join("../out/renderer-web")
      .canonicalize()?,
  };
  let server = tiny_http::Server::http("127.0.0.1:0")
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
  let port = server
    .server_addr()
    .to_ip()
    .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "no listen addr"))?
    .port();

  std::thread::spawn(move || {
    for request in server.incoming_requests() {
      let root = dist.clone();
      std::thread::spawn(move || {
        let url = request.url().split('?').next().unwrap_or("/").to_string();
        let rel = if url == "/" { "/index.html".to_string() } else { url };
        // Prevent path traversal.
        let rel = rel.trim_start_matches('/');
        if rel.contains("..") {
          let _ = request.respond(
            tiny_http::Response::from_string("forbidden").with_status_code(403),
          );
          return;
        }
        let path = root.join(rel);
        // SPA fallback for clean paths without an extension.
        let path = if path.exists() { path } else { root.join("index.html") };
        let mime = match path.extension().and_then(|e| e.to_str()) {
          Some("html") => "text/html; charset=utf-8",
          Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
          Some("css") => "text/css; charset=utf-8",
          Some("svg") => "image/svg+xml",
          Some("png") => "image/png",
          Some("jpg") | Some("jpeg") => "image/jpeg",
          Some("webp") => "image/webp",
          Some("ico") => "image/x-icon",
          Some("woff") => "font/woff",
          Some("woff2") => "font/woff2",
          Some("json") => "application/json",
          Some("wasm") => "application/wasm",
          Some("ttf") => "font/ttf",
          Some("otf") => "font/otf",
          Some("map") => "application/json",
          _ => "application/octet-stream",
        };
        match std::fs::File::open(&path) {
          Ok(file) => {
            let response = tiny_http::Response::from_file(file)
              .with_header(tiny_http::Header::from_bytes("Content-Type", mime).unwrap());
            let _ = request.respond(response);
          }
          Err(_) => {
            let _ = request.respond(
              tiny_http::Response::from_string("not found").with_status_code(404),
            );
          }
        }
      });
    }
  });
  Ok(port)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .runtime(tauri_runtime_wry::Wry::default())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
      app.handle().plugin(tauri_plugin_process::init())?;

      let plugin_host = PluginHost::default();
      let updater_plugin = Arc::new(UpdaterPlugin::new(app.handle().clone()));
      tauri::async_runtime::block_on(async {
        plugin_host.load_plugin(updater_plugin).await?;
        plugin_host.enable_plugin(UPDATE_PLUGIN_ID).await
      })
      .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error.to_string()))?;
      app.manage(plugin_host);

      let (child, port, token) = spawn_sidecar(app)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
      app.manage(SidecarState {
        child: Mutex::new(Some(child)),
      });

      // Inject the sidecar connection + environment before any page script runs.
      let init_script = format!(
        "window.__MODUS_RPC__={{port:{},token:{}}};window.__MODUS_ENV__={{platform:{},systemVersion:{},argv:[]}};",
        port,
        serde_json::to_string(&token).unwrap_or_else(|_| "\"\"".into()),
        serde_json::to_string(std::env::consts::OS).unwrap_or_else(|_| "\"linux\"".into()),
        serde_json::to_string("").unwrap_or_else(|_| "\"\"".into()),
      );
      let frontend_port = serve_frontend(app)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
      let webview_url = tauri::WebviewUrl::External(
        format!("http://127.0.0.1:{}/", frontend_port).parse().unwrap(),
      );
      let window = tauri::WebviewWindowBuilder::new(app, "main", webview_url)
        .title("Modus")
        .inner_size(1440.0, 900.0)
        .resizable(true)
        .initialization_script(&init_script)
        .build()?;
      // Standard OS menu (App/Edit/View/Window/Help) — OS-localized predefined
      // items, restores the accelerators the Electron Menu provided.
      let menu = tauri::menu::Menu::default(&app.handle())?;
      window.set_menu(menu)?;
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      modus_update_get_state,
      modus_update_check,
      modus_update_install,
      modus_update_dismiss,
      modus_update_restart,
      modus_update_open_release,
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      if matches!(event, tauri::RunEvent::Exit) {
        if let Some(state) = app_handle.try_state::<SidecarState>() {
          if let Some(mut child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
          }
        }
      }
    });
}
