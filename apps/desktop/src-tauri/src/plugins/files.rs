use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use rand::RngCore;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const FILES_PLUGIN_ID: &str = "@modus/files";
pub const CAPABILITY_LIST: &str = "files.list";
pub const CAPABILITY_READ: &str = "files.read";
pub const CAPABILITY_WRITE: &str = "files.write";
pub const CAPABILITY_WATCH: &str = "files.watch";
pub const CAPABILITY_WATCH_STATUS: &str = "files.watch-status";
pub const CAPABILITY_UNWATCH: &str = "files.unwatch";

const CAPABILITIES: [&str; 6] = [
  CAPABILITY_LIST,
  CAPABILITY_READ,
  CAPABILITY_WRITE,
  CAPABILITY_WATCH,
  CAPABILITY_WATCH_STATUS,
  CAPABILITY_UNWATCH,
];
const MAX_READ_BYTES: usize = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8000;
const FILES_EVENT: &str = "files:event";
const WATCH_DEBOUNCE: Duration = Duration::from_millis(300);

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn io_error(action: &str, error: std::io::Error) -> PluginError {
  PluginError::execution(format!("could not {action}: {error}"))
}

fn normalize_path(path: &Path) -> PathBuf {
  let mut normalized = PathBuf::new();
  for component in path.components() {
    match component {
      Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
      Component::RootDir => normalized.push(component.as_os_str()),
      Component::CurDir => {}
      Component::ParentDir => {
        if !normalized.pop() && !path.is_absolute() {
          normalized.push("..");
        }
      }
      Component::Normal(part) => normalized.push(part),
    }
  }
  normalized
}

fn absolute_path(path: &Path) -> PathBuf {
  if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
  }
}

fn workspace_root(cwd: &str) -> PathBuf {
  normalize_path(&absolute_path(Path::new(cwd)))
}

fn resolve_within(root: &Path, target: &str) -> PluginResult<PathBuf> {
  let raw = Path::new(target);
  let candidate = if raw.is_absolute() { raw.to_path_buf() } else { root.join(raw) };
  let candidate = normalize_path(&candidate);
  if candidate != *root && !candidate.starts_with(root) {
    return Err(PluginError::execution("Refusing to access a path outside the workspace."));
  }
  Ok(candidate)
}

fn rel_path(root: &Path, path: &Path) -> String {
  path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn input_object<'a>(
  input: &'a Value,
  channel: &str,
) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.as_object().ok_or_else(|| invalid(channel))
}


#[derive(Debug)]
enum WatchSignal {
  Paths(Vec<PathBuf>),
  Error,
}

struct WatchEntry {
  ref_count: usize,
  root: PathBuf,
  watcher: Option<RecommendedWatcher>,
  worker: Option<thread::JoinHandle<()>>,
}

type WatcherEntries = Arc<Mutex<HashMap<PathBuf, WatchEntry>>>;

fn watch_cwd<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a str> {
  input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| PluginError::execution(format!("Invalid IPC payload for {channel}: expected non-empty string")))
}

fn is_noise(path: &Path, root: &Path) -> bool {
  let Ok(relative) = path.strip_prefix(root) else {
    return true;
  };
  relative.components().any(|component| {
    matches!(
      component,
      Component::Normal(part) if part == "node_modules" || part == ".git"
    )
  })
}

fn emit_files_event(app: &AppHandle, root: &Path, paths: &[PathBuf], watching: Option<bool>) {
  let mut payload = serde_json::json!({
    "cwd": root.to_string_lossy(),
    "paths": paths.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>(),
  });
  if let Some(watching) = watching {
    payload["watching"] = Value::Bool(watching);
  }
  let _ = app.emit(FILES_EVENT, payload);
}

fn mark_watcher_unavailable(entries: &WatcherEntries, root: &Path) {
  if let Ok(mut entries) = entries.lock()
    && let Some(entry) = entries.get_mut(root)
  {
    entry.watcher = None;
  }
}

fn watch_worker(
  receiver: mpsc::Receiver<WatchSignal>,
  app: AppHandle,
  root: PathBuf,
  entries: WatcherEntries,
) {
  loop {
    let Ok(first) = receiver.recv() else {
      return;
    };
    if matches!(first, WatchSignal::Error) {
      mark_watcher_unavailable(&entries, &root);
      emit_files_event(&app, &root, &[], Some(false));
      return;
    }

    let mut pending = Vec::<PathBuf>::new();
    let mut seen = HashSet::<PathBuf>::new();
    let mut collect = |signal: WatchSignal| {
      match signal {
        WatchSignal::Paths(paths) => {
          for path in paths {
            if seen.insert(path.clone()) {
              pending.push(path);
            }
          }
        }
        WatchSignal::Error => {}
      }
    };
    collect(first);
    loop {
      match receiver.recv_timeout(WATCH_DEBOUNCE) {
        Ok(signal) => {
          if matches!(signal, WatchSignal::Error) {
            mark_watcher_unavailable(&entries, &root);
            emit_files_event(&app, &root, &[], Some(false));
            return;
          }
          collect(signal);
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
          emit_files_event(&app, &root, &pending, None);
          break;
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => return,
      }
    }
  }
}

fn start_watcher(entry: &mut WatchEntry, app: &AppHandle, entries: &WatcherEntries) {
  if entry.watcher.is_some() {
    return;
  }
  let root = entry.root.clone();
  let (sender, receiver) = mpsc::channel::<WatchSignal>();
  let callback_root = root.clone();
  let watcher_result = notify::recommended_watcher(move |result: notify::Result<Event>| {
    match result {
      Ok(event) => {
        let paths = event
          .paths
          .iter()
          .filter(|path| !is_noise(path, &callback_root))
          .cloned()
          .collect::<Vec<_>>();
        if event.paths.is_empty() || !paths.is_empty() {
          let _ = sender.send(WatchSignal::Paths(paths));
        }
      }
      Err(_) => {
        let _ = sender.send(WatchSignal::Error);
      }
    }
  });
  let Ok(mut watcher) = watcher_result else {
    return;
  };
  if watcher.watch(&root, RecursiveMode::Recursive).is_err() {
    return;
  }
  let worker = thread::spawn({
    let app = app.clone();
    let root = root.clone();
    let entries = entries.clone();
    move || watch_worker(receiver, app, root, entries)
  });
  entry.watcher = Some(watcher);
  entry.worker = Some(worker);
}

fn watch_workspace(entries: &WatcherEntries, app: &AppHandle, input: &Value) -> PluginResult<Value> {
  let cwd = watch_cwd(input, "files:watch")?;
  let root = workspace_root(cwd);
  let mut locked = entries.lock().map_err(|_| PluginError::PoisonedState)?;
  let entry = locked.entry(root.clone()).or_insert_with(|| WatchEntry {
    ref_count: 0,
    root: root.clone(),
    watcher: None,
    worker: None,
  });
  entry.ref_count += 1;
  start_watcher(entry, app, entries);
  Ok(Value::String(root.to_string_lossy().to_string()))
}

fn watch_status(entries: &WatcherEntries, input: &Value) -> PluginResult<Value> {
  let cwd = watch_cwd(input, "files:watch-status")?;
  let root = workspace_root(cwd);
  let entries = entries.lock().map_err(|_| PluginError::PoisonedState)?;
  Ok(Value::Bool(
    entries.get(&root).and_then(|entry| entry.watcher.as_ref()).is_some(),
  ))
}

fn unwatch_workspace(entries: &WatcherEntries, input: &Value) -> PluginResult<Value> {
  let cwd = watch_cwd(input, "files:unwatch")?;
  let root = workspace_root(cwd);
  let mut entries = entries.lock().map_err(|_| PluginError::PoisonedState)?;
  let Some(entry) = entries.get_mut(&root) else {
    return Ok(Value::Null);
  };
  entry.ref_count = entry.ref_count.saturating_sub(1);
  if entry.ref_count == 0 {
    entries.remove(&root);
  }
  Ok(Value::Null)
}

fn required_str<'a>(
  object: &'a serde_json::Map<String, Value>,
  key: &str,
  channel: &str,
) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn list_files(input: &Value) -> PluginResult<Value> {
  let object = input_object(input, "files:list")?;
  let cwd = required_str(object, "cwd", "files:list")?;
  let root = workspace_root(cwd);
  let directory = match object
    .get("dir")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
  {
    Some(dir) => resolve_within(&root, dir)?,
    None => root.clone(),
  };
  let entries = fs::read_dir(&directory).map_err(|error| io_error("list directory", error))?;
  let mut items = Vec::new();
  for entry in entries.flatten() {
    let path = entry.path();
    let Ok(file_type) = entry.file_type() else {
      continue;
    };
    let kind = if file_type.is_dir() {
      "directory"
    } else if file_type.is_file() {
      "file"
    } else if file_type.is_symlink() {
      let Ok(metadata) = fs::metadata(&path) else {
        continue;
      };
      if metadata.is_dir() { "directory" } else { "file" }
    } else {
      continue;
    };
    items.push(serde_json::json!({
      "name": entry.file_name().to_string_lossy(),
      "path": path.to_string_lossy(),
      "relativePath": rel_path(&root, &path),
      "kind": kind,
    }));
  }
  items.sort_by(|a, b| {
    let kind_order = |kind: &str| if kind == "directory" { 0 } else { 1 };
    kind_order(a["kind"].as_str().unwrap_or("file"))
      .cmp(&kind_order(b["kind"].as_str().unwrap_or("file")))
      .then_with(|| {
        a["name"]
          .as_str()
          .unwrap_or("")
          .to_lowercase()
          .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
      })
  });
  Ok(Value::Array(items))
}

fn looks_binary(bytes: &[u8]) -> bool {
  bytes.iter().take(BINARY_SNIFF_BYTES).any(|byte| *byte == 0)
}

fn read_file(input: &Value) -> PluginResult<Value> {
  let object = input_object(input, "files:read")?;
  let cwd = required_str(object, "cwd", "files:read")?;
  let target = required_str(object, "path", "files:read")?;
  let root = workspace_root(cwd);
  let path = resolve_within(&root, target)?;
  let metadata = fs::metadata(&path).map_err(|error| io_error("read file", error))?;
  if metadata.is_dir() {
    return Err(PluginError::execution("Path is a directory, not a file."));
  }
  let size = metadata.len();
  let mut bytes = Vec::new();
  fs::File::open(&path)
    .map_err(|error| io_error("read file", error))?
    .take(MAX_READ_BYTES as u64)
    .read_to_end(&mut bytes)
    .map_err(|error| io_error("read file", error))?;
  let binary = looks_binary(&bytes);
  let truncated = size > MAX_READ_BYTES as u64;
  Ok(serde_json::json!({
    "path": path.to_string_lossy(),
    "relativePath": rel_path(&root, &path),
    "size": size,
    "binary": binary,
    "truncated": if binary { false } else { truncated },
    "content": if binary { String::new() } else { String::from_utf8_lossy(&bytes).to_string() },
  }))
}

fn random_suffix() -> String {
  let mut bytes = [0_u8; 16];
  rand::rng().fill_bytes(&mut bytes);
  bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

struct WriteOutcome {
  result: Value,
  raw_cwd: String,
  root: PathBuf,
  path: PathBuf,
}

fn write_file(input: &Value) -> PluginResult<WriteOutcome> {
  let object = input_object(input, "files:write")?;
  let cwd = required_str(object, "cwd", "files:write")?;
  let target = required_str(object, "path", "files:write")?;
  let Some(content) = object.get("content").and_then(Value::as_str) else {
    return Err(invalid("files:write"));
  };
  let root = workspace_root(cwd);
  let path = resolve_within(&root, target)?;

  if path.exists() {
    let metadata = fs::metadata(&path).map_err(|error| io_error("inspect file", error))?;
    if metadata.is_dir() {
      return Err(PluginError::execution("Path is a directory, not a file."));
    }
    let mut sniff = Vec::new();
    fs::File::open(&path)
      .map_err(|error| io_error("inspect file", error))?
      .take(BINARY_SNIFF_BYTES as u64)
      .read_to_end(&mut sniff)
      .map_err(|error| io_error("inspect file", error))?;
    if looks_binary(&sniff) {
      return Err(PluginError::execution("Refusing to overwrite a binary file."));
    }
  }

  let temporary_path = PathBuf::from(format!(
    "{}.{}.{}.tmp",
    path.to_string_lossy(),
    std::process::id(),
    random_suffix()
  ));
  let write_result = (|| {
    {
      let mut temporary = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)
        .map_err(|error| io_error("write file", error))?;
      temporary
        .write_all(content.as_bytes())
        .map_err(|error| io_error("write file", error))?;
    }
    fs::rename(&temporary_path, &path).map_err(|error| io_error("write file", error))
  })();
  let _ = fs::remove_file(&temporary_path);
  write_result?;

  let size = content.len();
  Ok(WriteOutcome {
    result: serde_json::json!({
      "path": path.to_string_lossy(),
      "relativePath": rel_path(&root, &path),
      "size": size,
    }),
    raw_cwd: cwd.to_string(),
    root,
    path,
  })
}

#[derive(Clone, Copy)]
enum FilesCapabilityKind {
  List,
  Read,
  Write,
  Watch,
  WatchStatus,
  Unwatch,
}

struct FilesCapability {
  kind: FilesCapabilityKind,
  app: AppHandle,
  watchers: WatcherEntries,
}

impl CapabilityImplementation for FilesCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        FilesCapabilityKind::List => list_files(&context),
        FilesCapabilityKind::Read => read_file(&context),
        FilesCapabilityKind::Watch => watch_workspace(&self.watchers, &self.app, &context),
        FilesCapabilityKind::WatchStatus => watch_status(&self.watchers, &context),
        FilesCapabilityKind::Unwatch => unwatch_workspace(&self.watchers, &context),
        FilesCapabilityKind::Write => {
          let outcome = write_file(&context)?;
          let _ = self.app.emit(
            "git:event",
            serde_json::json!({ "cwd": outcome.raw_cwd, "kind": "working" }),
          );
          let _ = self.app.emit(
            "files:event",
            serde_json::json!({
              "cwd": outcome.root.to_string_lossy(),
              "paths": [outcome.path.to_string_lossy()],
            }),
          );
          Ok(outcome.result)
        }
      }
    })
  }
}

pub struct FilesPlugin {
  app: AppHandle,
  watchers: WatcherEntries,
}

impl FilesPlugin {
  pub fn new(app: AppHandle) -> Self {
    Self { app, watchers: Arc::new(Mutex::new(HashMap::new())) }
  }

  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: FILES_PLUGIN_ID.to_string(),
      name: "Modus Files".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace file listing, reading, atomic text writes, and filesystem watching".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|capability| modus_plugin_core::CapabilityProvision {
          capability: (*capability).to_string(),
          api_version: "1.0.0".to_string(),
          config: None,
        })
        .collect(),
      requires: PluginRequirements {
        modus: ">=0.2.0".to_string(),
        capabilities: Vec::new(),
        plugins: Vec::new(),
      },
      permissions: PluginPermissions::default(),
    }
  }
}

impl ModusPlugin for FilesPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_LIST => FilesCapabilityKind::List,
          CAPABILITY_READ => FilesCapabilityKind::Read,
          CAPABILITY_WRITE => FilesCapabilityKind::Write,
          CAPABILITY_WATCH => FilesCapabilityKind::Watch,
          CAPABILITY_WATCH_STATUS => FilesCapabilityKind::WatchStatus,
          CAPABILITY_UNWATCH => FilesCapabilityKind::Unwatch,
          _ => unreachable!("unmapped files capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(FilesCapability {
            kind,
            app: self.app.clone(),
            watchers: self.watchers.clone(),
          }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
      "modus-files-test-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
  }

  #[test]
  fn list_and_read_workspace_files() {
    let root = temp_root("read");
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/app.ts"), "export const x = 1;\n").unwrap();
    fs::write(root.join("bin.dat"), [1, 0, 2]).unwrap();

    let entries = list_files(&serde_json::json!({"cwd": root.to_string_lossy()}))
      .unwrap()
      .as_array()
      .unwrap()
      .clone();
    assert_eq!(entries[0]["name"], "src");

    let read = read_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "src/app.ts",
    }))
    .unwrap();
    assert_eq!(read["relativePath"], "src/app.ts");
    assert!(read["content"].as_str().unwrap().contains("export const x"));

    let binary = read_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "bin.dat",
    }))
    .unwrap();
    assert_eq!(binary["binary"], true);
    assert!(read_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "../x",
    }))
    .is_err());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn writes_text_atomically_and_rejects_binary_or_escape() {
    let root = temp_root("write");
    fs::create_dir_all(root.join("src")).unwrap();
    let outcome = write_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "src/new.ts",
      "content": "hello\n",
    }))
    .unwrap();
    assert_eq!(outcome.result["relativePath"], "src/new.ts");
    assert_eq!(outcome.result["size"], 6);
    assert_eq!(fs::read_to_string(root.join("src/new.ts")).unwrap(), "hello\n");

    fs::write(root.join("bin.dat"), [1, 0, 2]).unwrap();
    assert!(write_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "bin.dat",
      "content": "text",
    }))
    .is_err());
    assert!(write_file(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "path": "../escape.ts",
      "content": "text",
    }))
    .is_err());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn concurrent_write_temp_paths_are_unique() {
    let first = random_suffix();
    let second = random_suffix();
    assert_ne!(first, second);
  }

  #[test]
  fn noise_filter_matches_git_and_node_modules() {
    let root = Path::new("/repo");
    assert!(is_noise(Path::new("/repo/.git/config"), root));
    assert!(is_noise(Path::new("/repo/pkg/node_modules/x"), root));
    assert!(!is_noise(Path::new("/repo/pkg/src/index.ts"), root));
    assert!(is_noise(Path::new("/outside/file"), root));
  }

  #[test]
  fn manifest() {
    assert_eq!(FilesPlugin::manifest_definition().provides.len(), 6);
  }
}
