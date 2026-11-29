use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};

pub const GIT_PLUGIN_ID: &str = "@modus/git";
pub const CAPABILITY_IS_REPOSITORY: &str = "git.is-repository";
pub const CAPABILITY_LOG: &str = "git.log";

const CAPABILITIES: [&str; 2] = [CAPABILITY_IS_REPOSITORY, CAPABILITY_LOG];
const LOG_SEP: char = '\u{1f}';
const MAX_GIT_OUTPUT_BYTES: usize = 20 * 1024 * 1024;

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn is_wsl() -> bool {
  cfg!(target_os = "linux") && Path::new("/proc/sys/fs/binfmt_misc/WSLInterop").exists()
}

#[cfg(unix)]
fn executable_file(path: &Path) -> bool {
  use std::os::unix::fs::PermissionsExt;
  fs_metadata(path)
    .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    .unwrap_or(false)
}

#[cfg(not(unix))]
fn executable_file(path: &Path) -> bool {
  fs_metadata(path).map(|metadata| metadata.is_file()).unwrap_or(false)
}

fn fs_metadata(path: &Path) -> std::io::Result<std::fs::Metadata> {
  std::fs::metadata(path)
}

fn resolve_git_binary() -> &'static str {
  static GIT_BINARY: OnceLock<String> = OnceLock::new();
  GIT_BINARY.get_or_init(|| {
    if !is_wsl() {
      return "git".to_string();
    }
    for directory in std::env::var("PATH").unwrap_or_default().split(':') {
      if directory.is_empty() || directory.starts_with("/mnt") {
        continue;
      }
      let candidate = PathBuf::from(directory).join("git");
      if executable_file(&candidate) {
        return candidate.to_string_lossy().to_string();
      }
    }
    "git".to_string()
  })
}

fn git_command(cwd: &Path, args: &[String]) -> Command {
  let mut command = Command::new(resolve_git_binary());
  command
    .arg("-c")
    .arg("diff.autoRefreshIndex=false")
    .args(args)
    .current_dir(cwd)
    .env("GIT_TERMINAL_PROMPT", "0")
    .env("GIT_OPTIONAL_LOCKS", "0")
    .env("GIT_EDITOR", "true");
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
  }
  command
}

fn read_capped<R: Read + Send + 'static>(
  mut reader: R,
) -> std::thread::JoinHandle<(Vec<u8>, bool)> {
  std::thread::spawn(move || {
    let mut output = Vec::new();
    let mut total = 0_usize;
    let mut buffer = [0_u8; 8192];
    loop {
      let read = reader.read(&mut buffer).unwrap_or(0);
      if read == 0 {
        break;
      }
      let remaining = MAX_GIT_OUTPUT_BYTES.saturating_sub(total);
      output.extend_from_slice(&buffer[..read.min(remaining)]);
      total += read;
    }
    (output, total > MAX_GIT_OUTPUT_BYTES)
  })
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, PluginError> {
  let args = args.iter().map(|arg| (*arg).to_string()).collect::<Vec<_>>();
  let mut child = git_command(cwd, &args)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|error| PluginError::execution(format!("could not run git: {error}")))?;
  let stdout = child.stdout.take().map(read_capped);
  let stderr = child.stderr.take().map(read_capped);
  let status = child
    .wait()
    .map_err(|error| PluginError::execution(format!("could not run git: {error}")))?;
  let (stdout, stdout_overflow) = stdout.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
  let (stderr, stderr_overflow) = stderr.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
  if stdout_overflow || stderr_overflow {
    return Err(PluginError::execution("Git output exceeded the safe preview limit."));
  }
  if !status.success() {
    return Err(PluginError::execution(
      String::from_utf8_lossy(&stderr).trim().to_string(),
    ));
  }
  Ok(String::from_utf8_lossy(&stdout).to_string())
}

fn run_git_safe(cwd: &Path, args: &[&str]) -> String {
  run_git(cwd, args).map(|output| output.trim().to_string()).unwrap_or_default()
}

fn cwd_string<'a>(value: Option<&'a Value>, channel: &str) -> PluginResult<&'a str> {
  value
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|cwd| !cwd.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn is_repository(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_string(Some(input), "git:is-repository")?;
  let root = Path::new(cwd);
  Ok(Value::Bool(
    root.exists() && run_git_safe(root, &["rev-parse", "--is-inside-work-tree"]) == "true",
  ))
}

fn split_field<'a>(fields: &'a [&str], index: usize) -> &'a str {
  fields.get(index).copied().unwrap_or("")
}

fn commit_log(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid("git:log"));
  };
  let cwd = cwd_string(object.get("cwd"), "git:log")?;
  let limit = match object.get("limit") {
    None => 50_u32,
    Some(value) => {
      let Some(number) = value.as_f64() else {
        return Err(invalid("git:log"));
      };
      if number.fract() != 0.0 || !(1.0..=500.0).contains(&number) {
        return Err(invalid("git:log"));
      }
      number as u32
    }
  };
  let limit = limit.clamp(1, 500);
  let format = ["%H", "%h", "%s", "%an", "%aI", "%ar", "%P", "%D"].join(&LOG_SEP.to_string());
  let output = run_git_safe(
    Path::new(cwd),
    &[
      "log",
      &format!("--max-count={limit}"),
      &format!("--format={format}%x00"),
    ],
  );
  let mut commits = Vec::new();
  for record in output.split('\0') {
    let line = record.trim();
    if line.is_empty() {
      continue;
    }
    let fields = line.split(LOG_SEP).collect::<Vec<_>>();
    let hash = split_field(&fields, 0);
    if hash.is_empty() {
      continue;
    }
    let short_hash = split_field(&fields, 1);
    let parents = split_field(&fields, 6).trim();
    let refs = split_field(&fields, 7).trim();
    commits.push(serde_json::json!({
      "hash": hash,
      "shortHash": if short_hash.is_empty() { &hash[..7.min(hash.len())] } else { short_hash },
      "subject": split_field(&fields, 2),
      "author": split_field(&fields, 3),
      "date": split_field(&fields, 4),
      "relativeDate": split_field(&fields, 5),
      "parents": if parents.is_empty() {
        Vec::<String>::new()
      } else {
        parents.split_whitespace().map(str::to_string).collect::<Vec<_>>()
      },
      "refs": if refs.is_empty() {
        Vec::<String>::new()
      } else {
        refs.split(", ").map(str::trim).filter(|reference| !reference.is_empty()).map(str::to_string).collect::<Vec<_>>()
      },
    }));
  }
  Ok(Value::Array(commits))
}

#[derive(Clone, Copy)]
enum GitCapabilityKind {
  IsRepository,
  Log,
}

struct GitCapability {
  kind: GitCapabilityKind,
}

impl CapabilityImplementation for GitCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        GitCapabilityKind::IsRepository => is_repository(&context),
        GitCapabilityKind::Log => commit_log(&context),
      }
    })
  }
}

pub struct GitPlugin;

impl GitPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: GIT_PLUGIN_ID.to_string(),
      name: "Modus Git".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Read-only repository detection and commit history".to_string(),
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

impl ModusPlugin for GitPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_IS_REPOSITORY => GitCapabilityKind::IsRepository,
          CAPABILITY_LOG => GitCapabilityKind::Log,
          _ => unreachable!("unmapped git capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(GitCapability { kind }),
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
      "modus-git-test-{name}-{}",
      std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    root
  }

  fn git(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
      .args(args)
      .current_dir(cwd)
      .env("GIT_TERMINAL_PROMPT", "0")
      .output()
      .unwrap();
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_string()
  }

  #[test]
  fn detects_repositories() {
    let root = temp_root("detect");
    assert_eq!(is_repository(&Value::String(root.to_string_lossy().to_string())).unwrap(), false);
    git(&root, &["init"]);
    assert_eq!(is_repository(&Value::String(root.to_string_lossy().to_string())).unwrap(), true);
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn parses_commit_log_records() {
    let root = temp_root("log");
    git(&root, &["init"]);
    git(&root, &["config", "user.name", "Modus Test"]);
    git(&root, &["config", "user.email", "modus@example.com"]);
    std::fs::write(root.join("a.txt"), "one").unwrap();
    git(&root, &["add", "a.txt"]);
    git(&root, &["commit", "-m", "initial commit"]);
    std::fs::write(root.join("a.txt"), "two").unwrap();
    git(&root, &["add", "a.txt"]);
    git(&root, &["commit", "-m", "second commit"]);

    let result = commit_log(&serde_json::json!({
      "cwd": root.to_string_lossy(),
      "limit": 2,
    }))
    .unwrap();
    let commits = result.as_array().unwrap();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0]["subject"], "second commit");
    assert_eq!(commits[1]["subject"], "initial commit");
    assert_eq!(commits[0]["parents"].as_array().unwrap().len(), 1);
    assert!(commits[0]["refs"].as_array().unwrap().iter().any(|reference| reference.as_str().is_some_and(|value| value.contains("HEAD"))));
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn validates_git_log_input() {
    assert!(commit_log(&serde_json::json!({"cwd": "/tmp", "limit": 0})).is_err());
    assert!(commit_log(&serde_json::json!({"cwd": "/tmp", "limit": 1.5})).is_err());
    assert!(commit_log(&serde_json::json!({"cwd": "/tmp", "limit": 501})).is_err());
    assert!(commit_log(&serde_json::json!({"cwd": " "})).is_err());
  }

  #[test]
  fn manifest() {
    assert_eq!(GitPlugin::manifest_definition().provides.len(), 2);
  }
}
