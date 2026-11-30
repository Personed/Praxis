use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::thread;
use tauri::{AppHandle, Emitter};

pub const GIT_PLUGIN_ID: &str = "@modus/git";
pub const CAPABILITY_IS_REPOSITORY: &str = "git.is-repository";
pub const CAPABILITY_INIT: &str = "git.init";
pub const CAPABILITY_LOG: &str = "git.log";
pub const CAPABILITY_BRANCHES: &str = "git.branches";
pub const CAPABILITY_CHECKOUT: &str = "git.checkout";
pub const CAPABILITY_DIFF_STATS: &str = "git.diff-stats";
pub const CAPABILITY_DIFF_SESSION_STATS: &str = "git.diff-session-stats";
pub const CAPABILITY_RUN_WORKSPACE_REVISION: &str = "git.run-workspace-revision";
pub const CAPABILITY_DIFF_READ: &str = "git.diff-read";
pub const CAPABILITY_DIFF_STATUS: &str = "git.diff-status";
pub const CAPABILITY_DIFF_STAGE: &str = "git.diff-stage";
pub const CAPABILITY_DIFF_UNSTAGE: &str = "git.diff-unstage";
pub const CAPABILITY_DIFF_DISCARD_UNSTAGED: &str = "git.diff-discard-unstaged";
pub const CAPABILITY_DIFF_COMMIT_OR_PUSH: &str = "git.diff-commit-or-push";
pub const CAPABILITY_DIFF_FILE_PATCH: &str = "git.diff-file-patch";
pub const CAPABILITY_DIFF_REVIEW: &str = "git.diff-review";
pub const CAPABILITY_WATCH: &str = "git.watch";
pub const CAPABILITY_UNWATCH: &str = "git.unwatch";

const CAPABILITIES: [&str; 18] = [
  CAPABILITY_IS_REPOSITORY,
  CAPABILITY_INIT,
  CAPABILITY_LOG,
  CAPABILITY_BRANCHES,
  CAPABILITY_CHECKOUT,
  CAPABILITY_DIFF_STATS,
  CAPABILITY_DIFF_SESSION_STATS,
  CAPABILITY_RUN_WORKSPACE_REVISION,
  CAPABILITY_DIFF_READ,
  CAPABILITY_DIFF_STATUS,
  CAPABILITY_DIFF_STAGE,
  CAPABILITY_DIFF_UNSTAGE,
  CAPABILITY_DIFF_DISCARD_UNSTAGED,
  CAPABILITY_DIFF_COMMIT_OR_PUSH,
  CAPABILITY_DIFF_FILE_PATCH,
  CAPABILITY_DIFF_REVIEW,
  CAPABILITY_WATCH,
  CAPABILITY_UNWATCH,
];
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

pub(crate) fn git_command(cwd: &Path, args: &[String]) -> Command {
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

fn classify_git_error_bytes(stderr: &[u8]) -> PluginError {
  let raw = String::from_utf8_lossy(stderr).trim().to_string();
  let lower = raw.to_lowercase();
  let classified = if lower.contains("index.lock") || lower.contains("another git process") {
    "Another git operation is in progress (index.lock present). Wait for it to finish and retry.".to_string()
  } else if lower.contains("could not read from remote")
    || lower.contains("authentication failed")
    || lower.contains("permission denied")
    || lower.contains("terminal prompts disabled")
    || lower.contains("fatal: could not read")
  {
    "Git authentication failed. Configure a credential helper or check your access.".to_string()
  } else if lower.contains("non-fast-forward")
    || lower.contains("tip of your current branch is behind")
    || lower.contains("updates were rejected")
  {
    "The remote has commits you do not have locally. Pull (or fetch + rebase) before pushing.".to_string()
  } else if lower.contains("have diverged") || lower.contains("not possible to fast-forward") {
    "Local and remote branches have diverged; a fast-forward pull is not possible.".to_string()
  } else if lower.contains("conflict") || lower.contains("fix conflicts") || lower.contains("needs merge") || lower.contains("unmerged") {
    "Merge conflicts must be resolved before this operation can continue.".to_string()
  } else if lower.contains("no upstream") || lower.contains("no tracking information") {
    "The current branch has no upstream to pull from.".to_string()
  } else if lower.contains("no configured push destination")
    || lower.contains("does not appear to be a git repository")
    || lower.contains("no such remote")
  {
    "No git remote is configured. Add a remote before pushing or fetching.".to_string()
  } else if lower.contains("nothing to commit") || lower.contains("no changes added to commit") {
    "There are no staged changes to commit.".to_string()
  } else if raw.is_empty() {
    "Git command failed.".to_string()
  } else {
    raw
  };
  PluginError::execution(classified)
}

pub(crate) fn run_git_command(mut command: Command) -> Result<String, PluginError> {
  let mut child = command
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
    return Err(classify_git_error_bytes(&stderr));
  }
  Ok(String::from_utf8_lossy(&stdout).to_string())
}

pub(crate) fn run_git(cwd: &Path, args: &[&str]) -> Result<String, PluginError> {
  let args = args.iter().map(|arg| (*arg).to_string()).collect::<Vec<_>>();
  run_git_command(git_command(cwd, &args))
}

pub(crate) fn run_git_safe(cwd: &Path, args: &[&str]) -> String {
  run_git(cwd, args).map(|output| output.trim().to_string()).unwrap_or_default()
}

fn cwd_string<'a>(value: Option<&'a Value>, channel: &str) -> PluginResult<&'a str> {
  value
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|cwd| !cwd.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn init_repository(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_string(Some(input), "git:init")?;
  let root = Path::new(cwd);
  let already = root.exists() && run_git_safe(root, &["rev-parse", "--is-inside-work-tree"]) == "true";
  let output = if already {
    "Repository already initialized.".to_string()
  } else {
    run_git(root, &["init"])?
  };
  let is_repository = root.exists() && run_git_safe(root, &["rev-parse", "--is-inside-work-tree"]) == "true";
  crate::plugins::workspaces::upsert_workspace(cwd, is_repository)?;
  Ok(serde_json::json!({ "output": output }))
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

fn list_worktree_branches(cwd: &Path) -> std::collections::HashMap<String, String> {
  let output = run_git_safe(cwd, &["worktree", "list", "--porcelain"]);
  let mut branches = std::collections::HashMap::new();
  let mut worktree_path: Option<String> = None;
  for line in output.split('\n') {
    let line = line.strip_suffix('\r').unwrap_or(line);
    if let Some(path) = line.strip_prefix("worktree ") {
      worktree_path = Some(path.to_string());
    } else if let Some(branch) = line.strip_prefix("branch refs/heads/") {
      if let Some(path) = &worktree_path {
        branches.insert(branch.to_string(), path.clone());
      }
    } else if line.is_empty() {
      worktree_path = None;
    }
  }
  branches
}

fn branch_entry(name: &str, current: bool, remote: bool, upstream: Option<&str>, worktree_path: Option<&str>) -> Value {
  let mut object = serde_json::Map::new();
  object.insert("name".to_string(), Value::String(name.to_string()));
  object.insert("current".to_string(), Value::Bool(current));
  object.insert("remote".to_string(), Value::Bool(remote));
  if let Some(upstream) = upstream.filter(|value| !value.is_empty()) {
    object.insert("upstream".to_string(), Value::String(upstream.to_string()));
  }
  if let Some(path) = worktree_path.filter(|value| !value.is_empty()) {
    object.insert("worktreePath".to_string(), Value::String(path.to_string()));
  }
  Value::Object(object)
}

fn branches(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_string(Some(input), "git:branches")?;
  Ok(branch_summary(Path::new(cwd)))
}

/// `listBranches`: `{ current?, local, remote }` with failed git reads treated as empty.
pub(crate) fn branch_summary(root: &Path) -> Value {
  let worktree_branches = list_worktree_branches(root);
  let local_raw = run_git_safe(
    root,
    &[
      "for-each-ref",
      "--format=%(refname:short)%09%(HEAD)%09%(upstream:short)",
      "refs/heads",
    ],
  );
  let remote_raw = run_git_safe(
    root,
    &["for-each-ref", "--format=%(refname:short)", "refs/remotes"],
  );

  let mut current: Option<String> = None;
  let mut local = Vec::new();
  for line in local_raw.split('\n').filter(|line| !line.is_empty()) {
    let fields = line.split('\t').collect::<Vec<_>>();
    let name = split_field(&fields, 0);
    if name.is_empty() {
      continue;
    }
    let is_current = split_field(&fields, 1) == "*";
    if is_current {
      current = Some(name.to_string());
    }
    let upstream = split_field(&fields, 2);
    let worktree_path = worktree_branches.get(name).filter(|_| !is_current).map(String::as_str);
    local.push((name.to_string(), branch_entry(name, is_current, false, Some(upstream), worktree_path)));
  }
  local.sort_by(|a, b| {
    let a_current = a.1["current"].as_bool().unwrap_or(false);
    let b_current = b.1["current"].as_bool().unwrap_or(false);
    if a_current {
      std::cmp::Ordering::Less
    } else if b_current {
      std::cmp::Ordering::Greater
    } else {
      a.0.cmp(&b.0)
    }
  });
  let local = local.into_iter().map(|(_, entry)| entry).collect::<Vec<_>>();
  let remote = remote_raw
    .split('\n')
    .filter(|name| !name.is_empty() && !name.ends_with("/HEAD"))
    .map(|name| branch_entry(name, false, true, None, None))
    .collect::<Vec<_>>();
  let mut result = serde_json::Map::new();
  if let Some(current) = current {
    result.insert("current".to_string(), Value::String(current));
  }
  result.insert("local".to_string(), Value::Array(local));
  result.insert("remote".to_string(), Value::Array(remote));
  Value::Object(result)
}

fn normalize_path(path: &Path) -> PathBuf {
  let mut normalized = PathBuf::new();
  for component in path.components() {
    match component {
      std::path::Component::CurDir => {}
      std::path::Component::ParentDir => {
        normalized.pop();
      }
      part => normalized.push(part.as_os_str()),
    }
  }
  normalized
}

pub(crate) fn absolute_normalized(path: &Path) -> PathBuf {
  if path.is_absolute() {
    normalize_path(path)
  } else {
    normalize_path(&std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path))
  }
}

fn home_path() -> Option<PathBuf> {
  std::env::var_os("HOME")
    .or_else(|| std::env::var_os("USERPROFILE"))
    .map(PathBuf::from)
}

fn parse_git_file(path: &Path, working_tree: &Path) -> Option<PathBuf> {
  let contents = std::fs::read_to_string(path).ok()?;
  let trimmed = contents.trim();
  let rest = trimmed.strip_prefix("gitdir:")?.trim_start();
  if rest.is_empty() {
    return None;
  }
  Some(absolute_normalized(&working_tree.join(rest)))
}

pub(crate) fn resolve_repo_root(cwd: &Path) -> Option<PathBuf> {
  let mut current = absolute_normalized(cwd);
  let home = home_path().map(|path| absolute_normalized(&path));
  loop {
    if home.as_ref().is_some_and(|home| *home == current) {
      return None;
    }
    if current
      .file_name()
      .and_then(|name| name.to_str())
      .is_some_and(|name| name.ends_with(".git"))
      && current.join("HEAD").is_file()
    {
      return Some(current);
    }
    let dot_git = current.join(".git");
    if dot_git.is_dir() && dot_git.join("HEAD").is_file() {
      return Some(current);
    }
    if dot_git.is_file()
      && let Some(git_dir) = parse_git_file(&dot_git, &current)
      && git_dir.join("HEAD").is_file()
    {
      return Some(current);
    }
    if !current.pop() {
      return None;
    }
  }
}

fn linked_worktree_for_branch(cwd: &Path, branch: &str) -> Option<String> {
  let worktree_path = list_worktree_branches(cwd).get(branch)?.clone();
  let repo_root = resolve_repo_root(cwd)?;
  if absolute_normalized(Path::new(&worktree_path)) == repo_root {
    return None;
  }
  Some(worktree_path)
}

fn branch_exists_locally(cwd: &Path, name: &str) -> bool {
  run_git(cwd, &["show-ref", "--verify", &format!("refs/heads/{name}")]).is_ok()
}

fn checkout_result(kind: &str, output: String, branch: Option<&str>, worktree_path: Option<&str>) -> Value {
  let mut result = serde_json::Map::new();
  result.insert("output".to_string(), Value::String(output));
  result.insert("kind".to_string(), Value::String(kind.to_string()));
  if let Some(branch) = branch {
    result.insert("branch".to_string(), Value::String(branch.to_string()));
  }
  if let Some(path) = worktree_path {
    result.insert("worktreePath".to_string(), Value::String(path.to_string()));
  }
  Value::Object(result)
}

fn checkout(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid("git:checkout"));
  };
  let cwd = cwd_string(object.get("cwd"), "git:checkout")?;
  let Some(name) = object
    .get("name")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|name| !name.is_empty())
  else {
    return Err(invalid("git:checkout"));
  };
  let remote = match object.get("remote") {
    None => false,
    Some(value) => value.as_bool().ok_or_else(|| invalid("git:checkout"))?,
  };
  let root = Path::new(cwd);
  if !remote {
    if let Some(worktree_path) = linked_worktree_for_branch(root, name) {
      return Ok(checkout_result(
        "worktree",
        format!("Branch \"{name}\" is checked out in a linked worktree: {worktree_path}"),
        Some(name),
        Some(&worktree_path),
      ));
    }
    return Ok(checkout_result("ok", run_git(root, &["switch", name])?, None, None));
  }
  let local_name = name.find('/').map(|index| &name[index + 1..]).unwrap_or(name);
  if branch_exists_locally(root, local_name) {
    if let Some(worktree_path) = linked_worktree_for_branch(root, local_name) {
      return Ok(checkout_result(
        "worktree",
        format!("Branch \"{local_name}\" is checked out in a linked worktree: {worktree_path}"),
        Some(local_name),
        Some(&worktree_path),
      ));
    }
    return Ok(checkout_result("ok", run_git(root, &["switch", local_name])?, None, None));
  }
  Ok(checkout_result("ok", run_git(root, &["switch", "--track", name])?, None, None))
}

fn parse_numstat(output: &str) -> Vec<serde_json::Map<String, Value>> {
  let mut stats = Vec::new();
  for line in output.split('\n') {
    if line.trim().is_empty() {
      continue;
    }
    let parts = line.split('\t').collect::<Vec<_>>();
    if parts.len() < 3 {
      continue;
    }
    let path = parts[2..].join("\t");
    if path.is_empty() {
      continue;
    }
    let binary = parts[0] == "-" || parts[1] == "-";
    let mut item = serde_json::Map::new();
    item.insert("path".to_string(), Value::String(path));
    item.insert("added".to_string(), serde_json::json!(if binary { 0 } else { parts[0].parse::<u64>().unwrap_or(0) }));
    item.insert("removed".to_string(), serde_json::json!(if binary { 0 } else { parts[1].parse::<u64>().unwrap_or(0) }));
    item.insert("untracked".to_string(), Value::Bool(false));
    item.insert("binary".to_string(), Value::Bool(binary));
    stats.push(item);
  }
  stats
}

fn count_new_file_lines(cwd: &Path, path: &str) -> (u64, bool) {
  let Ok(mut file) = std::fs::File::open(cwd.join(path)) else {
    return (0, false);
  };
  let mut bytes = Vec::new();
  let _ = std::io::Read::take(&mut file, 4 * 1024 * 1024).read_to_end(&mut bytes);
  let bytes = bytes.as_slice();
  if bytes.contains(&0) {
    return (0, true);
  }
  if bytes.is_empty() {
    return (0, false);
  }
  let mut lines = bytes.iter().filter(|byte| **byte == b'\n').count() as u64;
  if bytes.last() != Some(&b'\n') {
    lines += 1;
  }
  (lines, false)
}

fn stat_number(file: &serde_json::Map<String, Value>, key: &str) -> u64 {
  file.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn diff_stats_for(cwd: &str, base: &str) -> PluginResult<Value> {
  let root = Path::new(cwd);
  let has_base = !run_git_safe(root, &["rev-parse", "--verify", &format!("{base}^{{commit}}")]).is_empty();
  let mut files = if has_base {
    parse_numstat(&run_git_safe(root, &["diff", "--numstat", base, "--"]))
  } else {
    Vec::new()
  };
  let base_paths = if has_base {
    run_git_safe(root, &["ls-tree", "-r", "--name-only", "-z", base])
      .split('\0')
      .filter(|path| !path.is_empty())
      .map(str::to_string)
      .collect::<std::collections::HashSet<_>>()
  } else {
    std::collections::HashSet::new()
  };
  for path in run_git_safe(root, &["ls-files", "--others", "--exclude-standard", "-z"])
    .split('\0')
    .filter(|path| !path.is_empty())
  {
    if base_paths.contains(path) {
      continue;
    }
    let (lines, binary) = count_new_file_lines(root, path);
    let mut item = serde_json::Map::new();
    item.insert("path".to_string(), Value::String(path.to_string()));
    item.insert("added".to_string(), serde_json::json!(lines));
    item.insert("removed".to_string(), serde_json::json!(0));
    item.insert("untracked".to_string(), Value::Bool(true));
    item.insert("binary".to_string(), Value::Bool(binary));
    files.push(item);
  }
  files.sort_by(|a, b| {
    a.get("path").and_then(Value::as_str).unwrap_or("").cmp(b.get("path").and_then(Value::as_str).unwrap_or(""))
  });
  let added = files.iter().map(|file| stat_number(file, "added")).sum::<u64>();
  let removed = files.iter().map(|file| stat_number(file, "removed")).sum::<u64>();
  let file_count = files.len();
  let truncated = file_count > 500;
  let visible = if truncated { files[..500].to_vec() } else { files };
  Ok(serde_json::json!({
    "files": visible,
    "added": added,
    "removed": removed,
    "fileCount": file_count,
    "truncated": truncated,
  }))
}

fn diff_stats(input: &Value) -> PluginResult<Value> {
  let (cwd, base) = if input.as_str().is_some() {
    (cwd_string(Some(input), "diff:stats")?, "HEAD".to_string())
  } else if let Some(object) = input.as_object() {
    let cwd = cwd_string(object.get("cwd"), "diff:stats-since")?;
    let Some(base) = object
      .get("base")
      .and_then(Value::as_str)
      .map(str::trim)
      .filter(|base| !base.is_empty())
    else {
      return Err(invalid("diff:stats-since"));
    };
    (cwd, base.to_string())
  } else {
    return Err(invalid("diff:stats"));
  };
  diff_stats_for(cwd, &base)
}

fn ensure_agent_checkpoint_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::workspaces::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists agent_sessions (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         title text not null,
         cwd text not null,
         status text not null,
         created_at text not null,
         updated_at text not null
       );
       create table if not exists agent_checkpoints (
         id text primary key,
         session_id text not null references agent_sessions(id) on delete cascade,
         run_id text,
         user_message_id text,
         cwd text not null,
         commit_hash text not null,
         kind text not null default 'auto',
         created_at text not null
       );",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize checkpoint base: {error}")))?;
  Ok(())
}

fn session_base_checkpoint_in(
  connection: &rusqlite::Connection,
  session_id: &str,
) -> PluginResult<Option<(String, String)>> {
  ensure_agent_checkpoint_schema(connection)?;
  connection
    .query_row(
      "select cwd, commit_hash
       from agent_checkpoints
       where session_id = ?1 and kind = 'auto'
         and cwd = (select cwd from agent_sessions where id = ?1)
       order by created_at asc, rowid asc
       limit 1",
      [session_id],
      |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read checkpoint base: {error}")))
}


fn run_git_bytes(cwd: &Path, args: &[String]) -> Result<Vec<u8>, ()> {
  let mut child = git_command(cwd, args)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|_| ())?;
  let stdout = child.stdout.take().map(read_capped);
  let stderr = child.stderr.take().map(read_capped);
  let start = Instant::now();
  let status = loop {
    match child.try_wait() {
      Ok(Some(status)) => break status,
      Ok(None) if start.elapsed() < Duration::from_secs(5) => std::thread::sleep(Duration::from_millis(10)),
      Ok(None) => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(());
      }
      Err(_) => return Err(()),
    }
  };
  let (stdout, stdout_overflow) = stdout.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
  let (_stderr, stderr_overflow) = stderr.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
  if stdout_overflow || stderr_overflow || !status.success() {
    return Err(());
  }
  Ok(stdout)
}

fn nul_path_list(bytes: &[u8]) -> Option<Vec<String>> {
  let text = String::from_utf8_lossy(bytes);
  let paths = text
    .split('\0')
    .filter(|path| !path.is_empty())
    .map(ToOwned::to_owned)
    .collect::<Vec<_>>();
  if paths.iter().any(|path| path.contains('\u{fffd}')) {
    return None;
  }
  Some(paths)
}

fn path_text(path: &Path) -> String {
  path.to_string_lossy().to_string()
}

fn same_path_text(left: &str, right: &str) -> bool {
  if cfg!(windows) {
    left.to_lowercase() == right.to_lowercase()
  } else {
    left == right
  }
}

fn contained_path(root: &Path, target: &Path) -> bool {
  let root_text = path_text(root);
  let target_text = path_text(target);
  let prefix = format!("{}{}", root_text, std::path::MAIN_SEPARATOR);
  if cfg!(windows) {
    target_text.to_lowercase().starts_with(&prefix.to_lowercase())
  } else {
    target_text.starts_with(&prefix)
  }
}

fn workspace_source_revision(cwd: &str, base_commit: &str) -> Option<String> {
  let cwd_path = Path::new(cwd);
  let top_level = String::from_utf8_lossy(&run_git_bytes(cwd_path, &["rev-parse".into(), "--show-toplevel".into()]).ok()?)
    .trim()
    .to_string();
  if top_level.is_empty() {
    return None;
  }
  let root = std::fs::canonicalize(top_level).ok()?;
  let real_cwd = std::fs::canonicalize(cwd_path).ok()?;
  if !contained_path(&root, &real_cwd) && root != real_cwd {
    return None;
  }
  let resolved_base = String::from_utf8_lossy(&run_git_bytes(&root, &["rev-parse".into(), "--verify".into(), format!("{base_commit}^{{commit}}")]).ok()?)
    .trim()
    .to_string();
  if resolved_base.len() < 40 || resolved_base.len() > 64 || !resolved_base.bytes().all(|byte| byte.is_ascii_hexdigit()) {
    return None;
  }
  let tracked = nul_path_list(&run_git_bytes(&root, &["diff".into(), "--name-only".into(), "--no-renames".into(), "-z".into(), resolved_base.clone(), "--".into()]).ok()?)?;
  let untracked = nul_path_list(&run_git_bytes(&root, &["ls-files".into(), "--others".into(), "--exclude-standard".into(), "-z".into()]).ok()?)?;
  let mut paths = tracked.into_iter().chain(untracked).collect::<Vec<_>>();
  paths.sort_by(|left, right| left.as_bytes().cmp(right.as_bytes()));
  paths.dedup();
  if paths.len() > 10_000 {
    return None;
  }

  let mut hash = Sha256::new();
  hash.update(b"modus-workspace-source-v1\0");
  hash.update(path_text(&root).as_bytes());
  hash.update(b"\0");
  hash.update(resolved_base.as_bytes());
  let mut total_bytes = 0_usize;
  for path in paths {
    if path.is_empty()
      || path.contains('\u{fffd}')
      || path.contains('\0')
      || Path::new(&path).is_absolute()
      || path.split(['\\', '/']).any(|part| part == "..")
    {
      return None;
    }
    let absolute_path = root.join(&path);
    if !contained_path(&root, &absolute_path) {
      return None;
    }
    hash.update(b"\0path\0");
    hash.update(path.as_bytes());
    hash.update(b"\0");
    let metadata = match std::fs::symlink_metadata(&absolute_path) {
      Ok(metadata) => metadata,
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
        hash.update(b"deleted\0");
        continue;
      }
      Err(_) => return None,
    };
    if !metadata.is_file() || metadata.len() > 8 * 1024 * 1024 {
      return None;
    }
    let real_path = std::fs::canonicalize(&absolute_path).ok()?;
    if !same_path_text(&path_text(&real_path), &path_text(&absolute_path)) {
      return None;
    }
    let content = std::fs::read(&absolute_path).ok()?;
    if content.len() > 8 * 1024 * 1024 || total_bytes + content.len() > 64 * 1024 * 1024 {
      return None;
    }
    total_bytes += content.len();
    #[cfg(unix)]
    let executable_mode = {
      use std::os::unix::fs::PermissionsExt;
      metadata.permissions().mode() & 0o111
    };
    #[cfg(not(unix))]
    let executable_mode = 0;
    hash.update(executable_mode.to_string().as_bytes());
    hash.update(b"\0");
    hash.update(content.len().to_string().as_bytes());
    hash.update(b"\0");
    hash.update(content);
  }
  Some(format!("{:x}", hash.finalize()))
}

fn valid_snapshot_id(value: Option<&Value>) -> Option<&str> {
  let text = value?.as_str()?;
  if text.is_empty() || text.encode_utf16().count() > 128 || text.chars().all(char::is_whitespace) {
    return None;
  }
  Some(text)
}

fn run_workspace_revision(input: &Value) -> PluginResult<Value> {
  let channel = "agent:run-workspace-revision";
  let Some(object) = input.as_object() else {
    return Err(invalid(channel));
  };
  if object.keys().any(|key| key != "sessionId" && key != "runId") {
    return Err(invalid(channel));
  }
  let Some(session_id) = valid_snapshot_id(object.get("sessionId")) else {
    return Err(invalid(channel));
  };
  let Some(run_id) = valid_snapshot_id(object.get("runId")) else {
    return Err(invalid(channel));
  };
  let connection = crate::plugins::sqlite::connect()?;
  ensure_agent_checkpoint_schema(&connection)?;
  let row = connection
    .query_row(
      "select c.cwd, s.cwd as current_cwd, c.commit_hash
       from agent_checkpoints c
       join agent_sessions s on s.id = c.session_id
       where c.session_id = ?1 and c.run_id = ?2 and c.kind = 'auto'
       order by c.rowid asc limit 1",
      rusqlite::params![session_id, run_id],
      |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read run workspace revision: {error}")))?;
  let Some((cwd, current_cwd, commit_hash)) = row else {
    return Ok(Value::Null);
  };
  let resolved_cwd = std::fs::canonicalize(&cwd).map(|path| path_text(&path)).unwrap_or(cwd);
  let resolved_current = std::fs::canonicalize(&current_cwd).map(|path| path_text(&path)).unwrap_or(current_cwd);
  if !same_path_text(&resolved_cwd, &resolved_current) {
    return Ok(Value::Null);
  }
  Ok(workspace_source_revision(&resolved_cwd, &commit_hash).map(Value::String).unwrap_or(Value::Null))
}

fn diff_session_stats(input: &Value) -> PluginResult<Value> {
  let Some(session_id) = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
  else {
    return Err(invalid("diff:session-stats"));
  };
  let connection = crate::plugins::sqlite::connect()?;
  let Some((cwd, base)) = session_base_checkpoint_in(&connection, session_id)? else {
    return Ok(serde_json::json!({
      "files": [],
      "added": 0,
      "removed": 0,
      "fileCount": 0,
      "truncated": false,
    }));
  };
  diff_stats_for(&cwd, &base)
}


fn normalize_resolved_path(path: &str) -> String {
  let path = Path::new(path);
  let absolute = if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(path)
  };
  let mut normalized = PathBuf::new();
  for component in absolute.components() {
    match component {
      std::path::Component::CurDir => {}
      std::path::Component::ParentDir => {
        normalized.pop();
      }
      _ => normalized.push(component.as_os_str()),
    }
  }
  normalized.to_string_lossy().to_string()
}

fn same_resolved_path(left: &str, right: &str) -> bool {
  same_path_text(&normalize_resolved_path(left), &normalize_resolved_path(right))
}

fn default_branch(cwd: &Path) -> Option<String> {
  let current = run_git_safe(cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
  let configured_remote = if current.is_empty() {
    String::new()
  } else {
    run_git_safe(cwd, &["config", "--get", &format!("branch.{current}.remote")])
  };
  let remotes = run_git_safe(cwd, &["remote"]).split('\n').filter(|remote| !remote.is_empty()).map(str::to_string).collect::<Vec<_>>();
  let remote = if !configured_remote.is_empty() && configured_remote != "." {
    Some(configured_remote)
  } else if remotes.len() == 1 {
    remotes.first().cloned()
  } else {
    None
  };
  if let Some(remote) = remote {
    let head = run_git_safe(cwd, &["symbolic-ref", "--quiet", "--short", &format!("refs/remotes/{remote}/HEAD")]);
    if !head.is_empty() {
      return Some(head);
    }
  }
  let configured = run_git_safe(cwd, &["config", "--get", "init.defaultBranch"]);
  if !configured.is_empty() && !run_git_safe(cwd, &["rev-parse", "--verify", &format!("{configured}^{{commit}}")]).is_empty() {
    return Some(configured);
  }
  None
}

fn branch_merge_base(cwd: &Path, base: Option<&str>) -> PluginResult<(String, String)> {
  let resolved_base = base.map(str::to_string).or_else(|| default_branch(cwd));
  let Some(resolved_base) = resolved_base.filter(|base| !base.is_empty()) else {
    return Err(PluginError::execution("Choose a base branch to review."));
  };
  let commit = run_git_safe(cwd, &["merge-base", "HEAD", &resolved_base]);
  if commit.is_empty() {
    return Err(PluginError::execution(format!("Unable to find a merge base with {resolved_base}.")));
  }
  Ok((resolved_base, commit))
}

fn last_turn_comparison(connection: &rusqlite::Connection, session_id: &str, cwd: &str) -> PluginResult<Value> {
  ensure_agent_checkpoint_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists agent_runs (
         id text primary key,
         session_id text not null references agent_sessions(id) on delete cascade,
         user_message_id text,
         prompt text not null,
         status text not null,
         model text,
         started_at text not null,
         completed_at text,
         error text
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize agent runs: {error}")))?;
  let run = connection
    .query_row(
      "select id, status from agent_runs where session_id = ?1 order by rowid desc limit 1",
      [session_id],
      |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agent run: {error}")))?;
  let Some((run_id, status)) = run else {
    return Ok(serde_json::json!({"state":"unavailable","reason":"no-turn","message":"No agent turn is available."}));
  };
  let mut statement = connection
    .prepare(
      "select cwd, commit_hash, kind from agent_checkpoints
       where session_id = ?1 and run_id = ?2 and kind in ('auto', 'turn-end')
       order by rowid asc",
    )
    .map_err(|error| PluginError::execution(format!("could not read turn checkpoints: {error}")))?;
  let rows = statement
    .query_map(rusqlite::params![session_id, run_id], |row| {
      Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
    })
    .map_err(|error| PluginError::execution(format!("could not read turn checkpoints: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read turn checkpoints: {error}")))?;
  let Some((start_cwd, from, _)) = rows.iter().find(|(_, _, kind)| kind == "auto") else {
    return Ok(serde_json::json!({"state":"unavailable","reason":"missing-start","message":"This turn has no starting snapshot."}));
  };
  if !same_resolved_path(start_cwd, cwd) {
    return Ok(serde_json::json!({"state":"unavailable","reason":"worktree-mismatch","message":"This turn belongs to a different worktree."}));
  }
  let live = status == "running" || status == "blocked";
  let end = rows.iter().rev().find(|(_, _, kind)| kind == "turn-end");
  if let Some((end_cwd, _, _)) = end
    && !same_resolved_path(end_cwd, cwd)
  {
    return Ok(serde_json::json!({"state":"unavailable","reason":"worktree-mismatch","message":"This turn belongs to a different worktree."}));
  }
  if !live && end.is_none() {
    return Ok(serde_json::json!({"state":"unavailable","reason":"missing-end","message":"Available after the next completed turn."}));
  }
  let mut comparison = serde_json::json!({
    "cwd": start_cwd,
    "from": from,
    "runId": run_id,
    "status": status,
    "live": live,
  });
  if let Some((_, to, _)) = end {
    comparison["to"] = Value::String(to.clone());
  }
  Ok(serde_json::json!({"state":"ready","comparison":comparison}))
}

const MAX_PATCH_BYTES: usize = 4 * 1024 * 1024;

fn inspect_bytes(bytes: &[u8], truncated: bool) -> (String, bool, bool, usize) {
  let binary = bytes.contains(&0);
  let mut line_length = 0usize;
  let mut max_line_length = 0usize;
  for byte in bytes {
    if *byte == b'\n' {
      max_line_length = max_line_length.max(line_length);
      line_length = 0;
    } else {
      line_length += 1;
    }
  }
  max_line_length = max_line_length.max(line_length);
  (
    if binary { String::new() } else { String::from_utf8_lossy(bytes).to_string() },
    binary,
    truncated,
    max_line_length,
  )
}

fn patch_result(patch: String) -> Value {
  let bytes = patch.as_bytes();
  let (_, _, _, max_line_length) = inspect_bytes(bytes, false);
  serde_json::json!({
    "patch": patch,
    "bytes": bytes.len(),
    "binary": patch.lines().any(|line| (line.starts_with("Binary files ") && line.ends_with(" differ")) || line == "GIT binary patch"),
    "truncated": false,
    "maxLineLength": max_line_length,
  })
}

fn truncated_patch_result(bytes: usize) -> Value {
  serde_json::json!({"patch":"","bytes":bytes,"binary":false,"truncated":true,"maxLineLength":0})
}

fn create_untracked_patch(path: &str, source: &str) -> String {
  let mut patch = format!("Index: {path}\n===================================================================\n--- {path}\n+++ {path}\n");
  if source.is_empty() {
    return patch;
  }
  let line_count = if source.ends_with('\n') {
    source.bytes().filter(|byte| *byte == b'\n').count()
  } else {
    source.bytes().filter(|byte| *byte == b'\n').count() + 1
  };
  patch.push_str(&format!("@@ -0,0 +1,{line_count} @@\n"));
  for line in source.split_inclusive('\n') {
    patch.push('+');
    patch.push_str(line.strip_suffix('\n').unwrap_or(line));
    patch.push('\n');
  }
  if !source.ends_with('\n') {
    patch.push_str("\\ No newline at end of file\n");
  }
  patch
}

fn read_working_version(path: &Path) -> (String, usize, bool, bool, usize) {
  let Ok(metadata) = std::fs::metadata(path) else {
    return (String::new(), 0, false, false, 0);
  };
  let size = metadata.len() as usize;
  if size > MAX_PATCH_BYTES {
    return (String::new(), size, false, true, 0);
  }
  let bytes = std::fs::read(path).unwrap_or_default();
  let (text, binary, truncated, max_line_length) = inspect_bytes(&bytes, false);
  (text, size, binary, truncated, max_line_length)
}

fn assert_safe_git_path(path: &str) -> PluginResult<()> {
  let trimmed = path.trim();
  if trimmed.is_empty() {
    return Err(PluginError::execution("File path is required."));
  }
  if Path::new(trimmed).is_absolute() || trimmed == "." || trimmed == ".." || trimmed.contains("../") || trimmed.contains("..\\") {
    return Err(PluginError::execution(format!("Refusing unsafe Git path: {path}")));
  }
  Ok(())
}

fn diff_file_patch(input: &Value) -> PluginResult<Value> {
  let channel = "diff:file-patch";
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  let cwd = cwd_string(object.get("cwd"), channel)?;
  let file_path = object.get("path").and_then(Value::as_str).map(str::trim).filter(|path| !path.is_empty()).ok_or_else(|| invalid(channel))?;
  let untracked = object.get("untracked").and_then(Value::as_bool).ok_or_else(|| invalid(channel))?;
  let ignore_whitespace = object.get("ignoreWhitespace").and_then(Value::as_bool).ok_or_else(|| invalid(channel))?;
  let original_path = match object.get("originalPath") {
    None => None,
    Some(value) => Some(
      value
        .as_str()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| invalid(channel))?,
    ),
  };
  assert_safe_git_path(file_path)?;
  if let Some(original) = original_path {
    assert_safe_git_path(original)?;
  }
  if untracked {
    let (text, bytes, binary, truncated, max_line_length) = read_working_version(&Path::new(cwd).join(file_path));
    if binary || truncated {
      return Ok(serde_json::json!({"patch":"","bytes":bytes,"binary":binary,"truncated":truncated,"maxLineLength":max_line_length}));
    }
    return Ok(patch_result(create_untracked_patch(file_path, &text)));
  }
  let target = object.get("target").and_then(Value::as_object).ok_or_else(|| invalid(channel))?;
  let target_type = target.get("type").and_then(Value::as_str).ok_or_else(|| invalid(channel))?;
  let root = Path::new(cwd);
  let mut flags = vec!["--no-ext-diff".to_string(), "--no-color".to_string(), "--unified=3".to_string(), "-M".to_string()];
  if ignore_whitespace {
    flags.push("--ignore-space-at-eol".to_string());
  }
  let mut paths = Vec::new();
  if let Some(original) = original_path {
    paths.push(original.to_string());
    if original != file_path {
      paths.push(file_path.to_string());
    }
  } else {
    paths.push(file_path.to_string());
  }
  let mut args: Vec<String>;
  match target_type {
    "commit" => {
      let commit = target.get("commit").and_then(Value::as_str).map(str::trim).filter(|commit| !commit.is_empty()).ok_or_else(|| invalid(channel))?;
      args = vec!["show".to_string(), "--format=".to_string(), "--root".to_string()];
      args.extend(flags);
      args.push(commit.to_string());
    }
    "staged" => {
      args = vec!["diff".to_string(), "--cached".to_string()];
      args.extend(flags);
    }
    "unstaged" => {
      args = vec!["diff".to_string()];
      args.extend(flags);
    }
    "branch" => {
      let base = match target.get("base") {
        None => None,
        Some(value) => Some(
          value
            .as_str()
            .map(str::trim)
            .filter(|base| !base.is_empty())
            .ok_or_else(|| invalid(channel))?,
        ),
      };
      let (_, commit) = branch_merge_base(root, base)?;
      args = vec!["diff".to_string()];
      args.extend(flags);
      args.push(commit);
    }
    "last-turn" => {
      let session_id = target.get("sessionId").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).ok_or_else(|| invalid(channel))?;
      let connection = crate::plugins::sqlite::connect()?;
      let resolution = last_turn_comparison(&connection, session_id, cwd)?;
      if resolution.get("state").and_then(Value::as_str) != Some("ready") {
        return Err(PluginError::execution(
          resolution.get("message").and_then(Value::as_str).unwrap_or("This turn is unavailable.").to_string(),
        ));
      }
      let comparison = resolution.get("comparison").ok_or_else(|| invalid(channel))?;
      let from = comparison.get("from").and_then(Value::as_str).ok_or_else(|| invalid(channel))?;
      args = vec!["diff".to_string()];
      args.extend(flags);
      args.push(from.to_string());
      if let Some(to) = comparison.get("to").and_then(Value::as_str) {
        args.push(to.to_string());
      }
    }
    _ => return Err(invalid(channel)),
  }
  args.push("--".to_string());
  args.extend(paths);
  match run_git_command(git_command(root, &args)) {
    Ok(patch) => {
      if patch.len() > MAX_PATCH_BYTES {
        Ok(truncated_patch_result(MAX_PATCH_BYTES + 1))
      } else {
        Ok(patch_result(patch))
      }
    }
    Err(error) if error.to_string().contains("exceeded the safe preview limit") => Ok(truncated_patch_result(MAX_PATCH_BYTES + 1)),
    Err(error) => Err(error),
  }
}


fn parse_review_diff(output: &str, staged: bool, unstaged: bool) -> Vec<Value> {
  let parts = output.split('\0').collect::<Vec<_>>();
  let mut changes = Vec::new();
  let mut index = 0usize;
  while parts.get(index).is_some_and(|part| part.starts_with(':')) {
    let header = parts[index];
    index += 1;
    let fields = header.split_whitespace().collect::<Vec<_>>();
    let status = fields.last().copied().unwrap_or("M").to_string();
    let same_mode_modify = status == "M"
      && fields.first().is_some_and(|mode| mode.trim_start_matches(':') == fields.get(1).copied().unwrap_or(""));
    let renamed = status.starts_with('R') || status.starts_with('C');
    let first_path = parts.get(index).copied().unwrap_or("");
    index += 1;
    let path = if renamed {
      let path = parts.get(index).copied().unwrap_or("");
      index += 1;
      path
    } else {
      first_path
    };
    if path.is_empty() {
      continue;
    }
    let mut change = serde_json::json!({
      "path": path,
      "status": status,
      "staged": staged,
      "unstaged": unstaged,
      "untracked": false,
    });
    if renamed {
      change["renamedFrom"] = Value::String(first_path.to_string());
    }
    changes.push((change, same_mode_modify));
  }

  let mut stats = std::collections::HashMap::<String, (u64, u64, bool)>::new();
  while index < parts.len() {
    let record = parts[index];
    index += 1;
    if record.is_empty() {
      continue;
    }
    let fields = record.split('\t').collect::<Vec<_>>();
    let added_raw = fields.first().copied().unwrap_or("0");
    let removed_raw = fields.get(1).copied().unwrap_or("0");
    let inline_path = fields.get(2).copied().unwrap_or("");
    let path = if !inline_path.is_empty() {
      inline_path
    } else {
      let path = parts.get(index + 1).copied().or_else(|| parts.get(index).copied()).unwrap_or("");
      index += 2;
      path
    };
    if path.is_empty() {
      continue;
    }
    let binary = added_raw == "-" || removed_raw == "-";
    stats.insert(
      path.to_string(),
      (
        if binary { 0 } else { added_raw.parse::<u64>().unwrap_or(0) },
        if binary { 0 } else { removed_raw.parse::<u64>().unwrap_or(0) },
        binary,
      ),
    );
  }

  let mut filtered = Vec::new();
  for (mut change, same_mode_modify) in changes {
    let path = change.get("path").and_then(Value::as_str).unwrap_or("").to_string();
    let Some((added, removed, binary)) = stats.get(&path).copied() else {
      if !same_mode_modify {
        change["added"] = serde_json::json!(0);
        change["removed"] = serde_json::json!(0);
        change["binary"] = Value::Bool(false);
        filtered.push(change);
      }
      continue;
    };
    change["added"] = serde_json::json!(added);
    change["removed"] = serde_json::json!(removed);
    change["binary"] = Value::Bool(binary);
    filtered.push(change);
  }
  filtered
}

fn untracked_review_files(cwd: &Path) -> Vec<Value> {
  let output = run_git_safe(cwd, &["ls-files", "--others", "--exclude-standard", "-z"]);
  let mut files = Vec::new();
  for path in output.split('\0').filter(|path| !path.is_empty()) {
    let (lines, binary) = count_new_file_lines(cwd, path);
    files.push(serde_json::json!({
      "path": path,
      "status": "??",
      "staged": false,
      "unstaged": true,
      "untracked": true,
      "added": lines,
      "removed": 0,
      "binary": binary,
    }));
  }
  files
}

fn ready_review(mut files: Vec<Value>, resolved_base: Option<String>, turn: Option<Value>) -> Value {
  files.sort_by(|left, right| {
    left.get("path").and_then(Value::as_str).unwrap_or("").cmp(right.get("path").and_then(Value::as_str).unwrap_or(""))
  });
  let added = files.iter().map(|file| file.get("added").and_then(Value::as_u64).unwrap_or(0)).sum::<u64>();
  let removed = files.iter().map(|file| file.get("removed").and_then(Value::as_u64).unwrap_or(0)).sum::<u64>();
  let file_count = files.len();
  let mut result = serde_json::json!({
    "state": "ready",
    "files": files,
    "totals": {"added": added, "removed": removed, "fileCount": file_count},
  });
  if let Some(base) = resolved_base {
    result["resolvedBase"] = Value::String(base);
  }
  if let Some(turn) = turn {
    result["turn"] = turn;
  }
  result
}

fn tracked_review(cwd: &Path, args: &[String], staged: bool, unstaged: bool) -> PluginResult<Vec<Value>> {
  Ok(parse_review_diff(&run_git_command(git_command(cwd, args))?, staged, unstaged))
}

fn diff_review(input: &Value) -> PluginResult<Value> {
  let channel = "diff:review";
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  let cwd = cwd_string(object.get("cwd"), channel)?;
  let target = object.get("target").and_then(Value::as_object).ok_or_else(|| invalid(channel))?;
  let target_type = target.get("type").and_then(Value::as_str).ok_or_else(|| invalid(channel))?;
  let root = Path::new(cwd);
  match target_type {
    "unstaged" => {
      let mut files = tracked_review(root, &["diff".into(), "-M".into(), "--raw".into(), "--numstat".into(), "-z".into(), "--".into()], false, true)?;
      files.extend(untracked_review_files(root));
      Ok(ready_review(files, None, None))
    }
    "staged" => {
      let files = tracked_review(root, &["diff".into(), "--cached".into(), "-M".into(), "--raw".into(), "--numstat".into(), "-z".into(), "--".into()], true, false)?;
      Ok(ready_review(files, None, None))
    }
    "commit" => {
      let commit = target.get("commit").and_then(Value::as_str).map(str::trim).filter(|commit| !commit.is_empty()).ok_or_else(|| invalid(channel))?;
      let files = tracked_review(
        root,
        &[
          "diff-tree".into(), "--root".into(), "--no-commit-id".into(), "-r".into(), "-M".into(), "--raw".into(), "--numstat".into(), "-z".into(), commit.into(), "--".into(),
        ],
        false,
        false,
      )?;
      Ok(ready_review(files, None, None))
    }
    "branch" => {
      let base = match target.get("base") {
        None => None,
        Some(value) => Some(value.as_str().map(str::trim).filter(|base| !base.is_empty()).ok_or_else(|| invalid(channel))?),
      };
      let (base, commit) = branch_merge_base(root, base)?;
      let mut files = tracked_review(root, &["diff".into(), "-M".into(), "--raw".into(), "--numstat".into(), "-z".into(), commit, "--".into()], false, false)?;
      files.extend(untracked_review_files(root));
      Ok(ready_review(files, Some(base), None))
    }
    "last-turn" => {
      let session_id = target.get("sessionId").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).ok_or_else(|| invalid(channel))?;
      let connection = crate::plugins::sqlite::connect()?;
      let resolution = last_turn_comparison(&connection, session_id, cwd)?;
      if resolution.get("state").and_then(Value::as_str) != Some("ready") {
        return Ok(resolution);
      }
      let comparison = resolution.get("comparison").ok_or_else(|| invalid(channel))?;
      let from = comparison.get("from").and_then(Value::as_str).ok_or_else(|| invalid(channel))?;
      let to = comparison.get("to").and_then(Value::as_str);
      let mut args = vec!["diff".to_string(), "-M".to_string(), "--raw".to_string(), "--numstat".to_string(), "-z".to_string(), from.to_string()];
      if let Some(to) = to {
        args.push(to.to_string());
      }
      args.push("--".to_string());
      let mut files = tracked_review(root, &args, false, false)?;
      if to.is_none() {
        files.extend(untracked_review_files(root));
      }
      let turn = serde_json::json!({
        "runId": comparison.get("runId").and_then(Value::as_str).unwrap_or(""),
        "status": comparison.get("status").and_then(Value::as_str).unwrap_or(""),
        "live": comparison.get("live").and_then(Value::as_bool).unwrap_or(false),
      });
      Ok(ready_review(files, None, Some(turn)))
    }
    _ => Err(invalid(channel)),
  }
}

fn diff_read(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else { return Err(invalid("diff:read")); };
  let cwd = cwd_string(object.get("cwd"), "diff:read")?;
  let path = object.get("path").and_then(Value::as_str).map(str::trim).filter(|path| !path.is_empty());
  if object.get("path").is_some_and(|value| !value.is_string()) { return Err(invalid("diff:read")); }
  let mode = match object.get("mode") {
    None => "unstaged",
    Some(value) => value.as_str().filter(|mode| ["unstaged", "staged", "working-state"].contains(mode)).ok_or_else(|| invalid("diff:read"))?,
  };
  let mut args = vec!["diff"];
  if mode == "staged" { args.push("--cached"); }
  if let Some(path) = path { args.push("--"); args.push(path); }
  let output = run_git(Path::new(cwd), &args)?;
  Ok(serde_json::json!({"path": path.unwrap_or("."), "diff": output, "mode": mode}))
}

fn list_changes(cwd: &Path) -> PluginResult<Vec<Value>> {
  let output = run_git(cwd, &["status", "--porcelain=v1", "-z"])?;
  let parts = output.split('\0').filter(|part| !part.is_empty()).collect::<Vec<_>>();
  let mut changes = Vec::new();
  let mut index = 0;
  while index < parts.len() {
    let entry = parts[index];
    if entry.len() < 3 { index += 1; continue; }
    let status = &entry[..2.min(entry.len())];
    let first = status.chars().next().unwrap_or(' ');
    let second = status.chars().nth(1).unwrap_or(' ');
    let renamed = status.contains('R') || status.contains('C');
    let mut item = serde_json::Map::new();
    item.insert("path".into(), Value::String(entry[3..].to_string()));
    item.insert("status".into(), Value::String(status.trim().to_string()));
    item.insert("staged".into(), Value::Bool(first != ' ' && first != '?'));
    item.insert("unstaged".into(), Value::Bool(second != ' ' || status == "??"));
    item.insert("untracked".into(), Value::Bool(status == "??"));
    if renamed && index + 1 < parts.len() {
      index += 1;
      item.insert("renamedFrom".into(), Value::String(parts[index].to_string()));
    }
    changes.push(Value::Object(item));
    index += 1;
  }
  Ok(changes)
}

fn diff_status(input: &Value) -> PluginResult<Value> {
  let cwd = cwd_string(Some(input), "diff:status")?;
  let root = Path::new(cwd);
  let branch = run_git_safe(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
  let remotes = run_git_safe(root, &["remote"]);
  let upstream = run_git_safe(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  let mut ahead = 0_u64;
  let mut behind = 0_u64;
  if !upstream.is_empty() {
    let counts = run_git_safe(root, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]);
    let mut fields = counts.split_whitespace();
    behind = fields.next().and_then(|v| v.parse().ok()).unwrap_or(0);
    ahead = fields.next().and_then(|v| v.parse().ok()).unwrap_or(0);
  }
  let changes = list_changes(root)?;
  let staged_count = changes.iter().filter(|c| c["staged"].as_bool().unwrap_or(false)).count();
  let unstaged_count = changes.iter().filter(|c| c["unstaged"].as_bool().unwrap_or(false) || c["untracked"].as_bool().unwrap_or(false)).count();
  let merge_in_progress = !run_git_safe(root, &["rev-parse", "--verify", "MERGE_HEAD"]).is_empty();
  let conflict_files = if merge_in_progress {
    run_git_safe(root, &["diff", "--name-only", "--diff-filter=U", "-z"]).split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect::<Vec<_>>()
  } else { Vec::new() };
  let working = diff_stats(&Value::String(cwd.to_string()))?;
  let mut result = serde_json::Map::new();
  if !branch.is_empty() { result.insert("branch".into(), Value::String(branch)); }
  result.insert("hasRemote".into(), Value::Bool(!remotes.is_empty()));
  result.insert("hasUpstream".into(), Value::Bool(!upstream.is_empty()));
  result.insert("ahead".into(), serde_json::json!(ahead));
  result.insert("behind".into(), serde_json::json!(behind));
  result.insert("added".into(), working["added"].clone());
  result.insert("removed".into(), working["removed"].clone());
  result.insert("stagedCount".into(), serde_json::json!(staged_count));
  result.insert("unstagedCount".into(), serde_json::json!(unstaged_count));
  result.insert("mergeInProgress".into(), Value::Bool(merge_in_progress));
  result.insert("conflictFiles".into(), serde_json::json!(conflict_files));
  Ok(Value::Object(result))
}

fn validate_diff_path_input(input: &Value, channel: &str) -> PluginResult<(String, String)> {
  let Some(object) = input.as_object() else { return Err(invalid(channel)); };
  let cwd = cwd_string(object.get("cwd"), channel)?.to_string();
  let Some(path) = object.get("path").and_then(Value::as_str).map(str::trim).filter(|path| !path.is_empty()) else {
    return Err(invalid(channel));
  };
  Ok((cwd, path.to_string()))
}

fn assert_safe_relative_path(path: &str) -> PluginResult<()> {
  let trimmed = path.trim();
  if trimmed.is_empty() {
    return Err(PluginError::execution("File path is required."));
  }
  if Path::new(trimmed).is_absolute()
    || trimmed == "."
    || trimmed == ".."
    || trimmed.contains("../")
    || trimmed.contains("..\\")
  {
    return Err(PluginError::execution(format!("Refusing unsafe Git path: {path}")));
  }
  Ok(())
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GitWatchKind {
  Working,
  Refs,
  Config,
  Head,
  RemoteRefs,
  Index,
  Lock,
}

impl GitWatchKind {
  fn rank(self) -> u8 {
    match self {
      Self::Lock => 5,
      Self::Index => 4,
      Self::Head | Self::RemoteRefs => 3,
      Self::Refs | Self::Config => 2,
      Self::Working => 1,
    }
  }

  fn as_str(self) -> &'static str {
    match self {
      Self::Working => "working",
      Self::Refs => "refs",
      Self::Config => "config",
      Self::Head => "head",
      Self::RemoteRefs => "remote-refs",
      Self::Index => "index",
      Self::Lock => "lock",
    }
  }
}

struct GitWatchEntry {
  ref_count: usize,
  git_dir: PathBuf,
  common_git_dir: PathBuf,
  watchers: Vec<RecommendedWatcher>,
  pending_kind: Option<GitWatchKind>,
  locked: bool,
  worker: Option<thread::JoinHandle<()>>,
}

type GitWatchEntries = Arc<Mutex<HashMap<PathBuf, GitWatchEntry>>>;

fn merge_git_kind(current: Option<GitWatchKind>, next: GitWatchKind) -> Option<GitWatchKind> {
  Some(match current {
    Some(current) if current.rank() >= next.rank() => current,
    _ => next,
  })
}

fn classify_git_path(entry: &GitWatchEntry, path: &Path) -> GitWatchKind {
  let in_git_dir = path.starts_with(&entry.git_dir) || path.starts_with(&entry.common_git_dir);
  if !in_git_dir {
    return GitWatchKind::Working;
  }
  match path.file_name().and_then(|name| name.to_str()) {
    Some("index.lock") => return GitWatchKind::Lock,
    Some("index") => return GitWatchKind::Index,
    Some("HEAD" | "ORIG_HEAD" | "MERGE_HEAD") => return GitWatchKind::Head,
    Some("config") => return GitWatchKind::Config,
    _ => {}
  }
  let relative = path
    .strip_prefix(&entry.common_git_dir)
    .ok()
    .or_else(|| path.strip_prefix(&entry.git_dir).ok());
  let Some(relative) = relative else {
    return GitWatchKind::Refs;
  };
  let mut components = relative.components();
  if components.next().and_then(|part| part.as_os_str().to_str()) == Some("refs") {
    if components.next().and_then(|part| part.as_os_str().to_str()) == Some("remotes") {
      return GitWatchKind::RemoteRefs;
    }
    return GitWatchKind::Refs;
  }
  GitWatchKind::Refs
}

enum GitWatchSignal {
  Paths(Vec<PathBuf>),
}

fn process_git_watch_paths(entries: &GitWatchEntries, root: &Path, paths: &[PathBuf]) {
  for path in paths {
    let Ok(mut entries) = entries.lock() else {
      return;
    };
    let Some(entry) = entries.get_mut(root) else {
      return;
    };
    let kind = classify_git_path(entry, path);
    if entry.git_dir.join("index.lock").exists() {
      entry.locked = true;
      if kind != GitWatchKind::Lock {
        entry.pending_kind = merge_git_kind(entry.pending_kind, kind);
      }
    } else {
      if entry.locked {
        entry.locked = false;
        entry.pending_kind = merge_git_kind(entry.pending_kind, GitWatchKind::Index);
      }
      if kind != GitWatchKind::Lock {
        entry.pending_kind = merge_git_kind(entry.pending_kind, kind);
      }
    }
  }
}

fn git_watch_flush_kind(entry: &mut GitWatchEntry) -> Option<GitWatchKind> {
  if entry.git_dir.join("index.lock").exists() {
    entry.locked = true;
    return None;
  }
  if entry.locked {
    entry.locked = false;
    entry.pending_kind = merge_git_kind(entry.pending_kind, GitWatchKind::Index);
  }
  Some(entry.pending_kind.take().unwrap_or(GitWatchKind::Working))
}

fn git_watch_worker(
  receiver: mpsc::Receiver<GitWatchSignal>,
  entries: GitWatchEntries,
  root: PathBuf,
  app: AppHandle,
) {
  loop {
    let Ok(GitWatchSignal::Paths(first)) = receiver.recv() else {
      return;
    };
    process_git_watch_paths(&entries, &root, &first);
    loop {
      match receiver.recv_timeout(Duration::from_millis(400)) {
        Ok(GitWatchSignal::Paths(paths)) => process_git_watch_paths(&entries, &root, &paths),
        Err(mpsc::RecvTimeoutError::Timeout) => {
          let kind = {
            let Ok(mut entries) = entries.lock() else {
              return;
            };
            let Some(entry) = entries.get_mut(&root) else {
              return;
            };
            git_watch_flush_kind(entry)
          };
          if let Some(kind) = kind {
            let _ = app.emit(
              "git:event",
              serde_json::json!({ "cwd": root.to_string_lossy(), "kind": kind.as_str() }),
            );
            break;
          }
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => return,
      }
    }
  }
}

fn watch_git_dir(dir: &Path, sender: mpsc::Sender<GitWatchSignal>) -> Option<RecommendedWatcher> {
  let watched_dir = dir.to_path_buf();
  let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
    if let Ok(event) = result {
      let paths = if event.paths.is_empty() { vec![watched_dir.clone()] } else { event.paths };
      let _ = sender.send(GitWatchSignal::Paths(paths));
    }
  })
  .ok()?;
  watcher.watch(dir, RecursiveMode::Recursive).ok()?;
  Some(watcher)
}

fn derive_common_git_dir(git_dir: &Path) -> PathBuf {
  let mut current = git_dir.to_path_buf();
  loop {
    if current.file_name().and_then(|name| name.to_str()) == Some(".git") {
      return current;
    }
    if !current.pop() {
      return git_dir.to_path_buf();
    }
  }
}

fn git_watch_cwd<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a str> {
  input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| PluginError::execution(format!("Invalid IPC payload for {channel}: expected non-empty string")))
}

fn watch_repo(entries: &GitWatchEntries, app: &AppHandle, input: &Value) -> PluginResult<Value> {
  let cwd = git_watch_cwd(input, "git:watch")?;
  let cwd = absolute_normalized(Path::new(cwd));
  let Some((root, git_dir)) = resolve_repo_git_dir(&cwd) else {
    return Ok(Value::Null);
  };
  let mut locked = entries.lock().map_err(|_| PluginError::PoisonedState)?;
  if let Some(entry) = locked.get_mut(&root) {
    entry.ref_count += 1;
    return Ok(Value::String(root.to_string_lossy().to_string()));
  }
  let common_git_dir = derive_common_git_dir(&git_dir);
  let (sender, receiver) = mpsc::channel::<GitWatchSignal>();
  let mut entry = GitWatchEntry {
    ref_count: 1,
    git_dir: git_dir.clone(),
    common_git_dir: common_git_dir.clone(),
    watchers: Vec::new(),
    pending_kind: None,
    locked: false,
    worker: None,
  };
  let mut dirs = vec![root.clone()];
  if !git_dir.starts_with(&root) {
    dirs.push(git_dir.clone());
  }
  if !common_git_dir.starts_with(&root) && common_git_dir != git_dir {
    dirs.push(common_git_dir.clone());
  }
  for dir in dirs {
    if let Some(watcher) = watch_git_dir(&dir, sender.clone()) {
      entry.watchers.push(watcher);
    }
  }
  entry.worker = Some(thread::spawn({
    let entries = entries.clone();
    let root = root.clone();
    let app = app.clone();
    move || git_watch_worker(receiver, entries, root, app)
  }));
  locked.insert(root.clone(), entry);
  Ok(Value::String(root.to_string_lossy().to_string()))
}

fn unwatch_repo(entries: &GitWatchEntries, input: &Value) -> PluginResult<Value> {
  let cwd = git_watch_cwd(input, "git:unwatch")?;
  let cwd = absolute_normalized(Path::new(cwd));
  let resolved_root = resolve_repo_git_dir(&cwd).map(|(root, _)| root);
  let mut entries = entries.lock().map_err(|_| PluginError::PoisonedState)?;
  let root = resolved_root.or_else(|| {
    entries
      .keys()
      .find(|root| cwd.starts_with(root))
      .cloned()
  });
  let Some(root) = root else {
    return Ok(Value::Null);
  };
  let Some(entry) = entries.get_mut(&root) else {
    return Ok(Value::Null);
  };
  entry.ref_count = entry.ref_count.saturating_sub(1);
  if entry.ref_count == 0 {
    entries.remove(&root);
  }
  Ok(Value::Null)
}

fn resolve_repo_git_dir(cwd: &Path) -> Option<(PathBuf, PathBuf)> {
  let mut current = absolute_normalized(cwd);
  let home = home_path().map(|path| absolute_normalized(&path));
  loop {
    if home.as_ref().is_some_and(|home| *home == current) { return None; }
    if current.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.ends_with(".git")) && current.join("HEAD").is_file() {
      return Some((current.clone(), current));
    }
    let dot_git = current.join(".git");
    if dot_git.is_dir() && dot_git.join("HEAD").is_file() {
      return Some((current, dot_git));
    }
    if dot_git.is_file()
      && let Some(git_dir) = parse_git_file(&dot_git, &current)
      && git_dir.join("HEAD").is_file()
    {
      return Some((current, git_dir));
    }
    if !current.pop() { return None; }
  }
}

fn assert_writable(cwd: &Path) -> PluginResult<()> {
  if let Some((_, git_dir)) = resolve_repo_git_dir(cwd)
    && git_dir.join("index.lock").exists()
  {
    return Err(PluginError::execution("Another git operation is in progress (index.lock present). Wait for it to finish and retry."));
  }
  Ok(())
}

fn has_head(cwd: &Path) -> bool {
  !run_git_safe(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_empty()
}

fn resolve_user_path() -> Option<&'static str> {
  static USER_PATH: OnceLock<Option<String>> = OnceLock::new();
  if cfg!(windows) {
    return None;
  }
  USER_PATH
    .get_or_init(|| {
      let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
      let fallback = std::env::var("PATH").ok();
      let child = Command::new(shell)
        .args(["-lc", "printf %s \"$PATH\""])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
      let mut child = match child {
        Ok(child) => child,
        Err(_) => return fallback,
      };
      let mut stdout = child.stdout.take();
      let started = std::time::Instant::now();
      let output = loop {
        match child.try_wait() {
          Ok(Some(status)) => {
            let mut bytes = Vec::new();
            if let Some(mut reader) = stdout.take() {
              let _ = reader.read_to_end(&mut bytes);
            }
            break if status.success() { Some(bytes) } else { None };
          }
          Ok(None) if started.elapsed() < std::time::Duration::from_millis(2500) => {
            std::thread::sleep(std::time::Duration::from_millis(10));
          }
          Ok(None) => {
            let _ = child.kill();
            let _ = child.wait();
            break None;
          }
          Err(_) => break None,
        }
      };
      output
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string())
        .filter(|path| !path.is_empty())
        .or(fallback)
    })
    .as_deref()
}

fn run_git_hook(cwd: &Path, args: &[&str]) -> Result<String, PluginError> {
  let args = args.iter().map(|arg| (*arg).to_string()).collect::<Vec<_>>();
  let mut command = git_command(cwd, &args);
  if let Some(path) = resolve_user_path() {
    command.env("PATH", path);
  }
  run_git_command(command)
}

fn diff_file_action(input: &Value, action: &str) -> PluginResult<Value> {
  let channel = match action {
    "stage" => "diff:stage",
    "unstage" => "diff:unstage",
    _ => "diff:discard-unstaged",
  };
  let (cwd, path) = validate_diff_path_input(input, channel)?;
  assert_safe_relative_path(&path)?;
  let root = Path::new(&cwd);
  assert_writable(root)?;
  match action {
    "stage" => {
      run_git(root, &["add", "-A", "--", &path])?;
    }
    "unstage" => {
      if has_head(root) {
        run_git(root, &["restore", "--staged", "--", &path])?;
      } else {
        run_git(root, &["rm", "--cached", "--quiet", "--", &path])?;
      }
    }
    _ => {
      let change = list_changes(root)?.into_iter().find(|change| change["path"].as_str() == Some(path.as_str()));
      let Some(change) = change else {
        return Err(PluginError::execution(format!("No local change found for {path}.")));
      };
      if change["untracked"].as_bool().unwrap_or(false) {
        return Err(PluginError::execution("Discarding untracked files is disabled. Delete the file manually after review."));
      }
      if !change["unstaged"].as_bool().unwrap_or(false) {
        return Err(PluginError::execution(format!("No unstaged change found for {path}.")));
      }
      run_git(root, &["restore", "--worktree", "--", &path])?;
    }
  }
  Ok(Value::Null)
}

fn required_bool(object: &serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<bool> {
  object.get(key).and_then(Value::as_bool).ok_or_else(|| invalid(channel))
}

fn stage_all(cwd: &Path) -> PluginResult<()> {
  assert_writable(cwd)?;
  run_git(cwd, &["add", "-A"])?;
  Ok(())
}

fn commit_changes(cwd: &Path, message: &str) -> PluginResult<String> {
  assert_writable(cwd)?;
  let trimmed = message.trim();
  if trimmed.is_empty() {
    return Err(PluginError::execution("Commit message is required."));
  }
  if run_git(cwd, &["diff", "--cached"])?.trim().is_empty() {
    return Err(PluginError::execution("No staged changes to commit."));
  }
  run_git_hook(cwd, &["commit", "-m", trimmed])
}

fn push_current_branch(cwd: &Path) -> PluginResult<String> {
  let summary = diff_status(&Value::String(cwd.to_string_lossy().to_string()))?;
  let branch = summary["branch"].as_str().ok_or_else(|| {
    PluginError::execution("HEAD is detached. Check out a branch first.")
  })?;
  if !summary["hasRemote"].as_bool().unwrap_or(false) {
    return Err(PluginError::execution("No git remote is configured. Add a remote before pushing or fetching."));
  }
  if summary["hasUpstream"].as_bool().unwrap_or(false) {
    return run_git_hook(cwd, &["push"]);
  }
  let remotes = run_git_safe(cwd, &["remote"])
    .split('\n')
    .filter(|remote| !remote.is_empty())
    .map(str::to_string)
    .collect::<Vec<_>>();
  let remote = if remotes.iter().any(|remote| remote == "origin") {
    "origin".to_string()
  } else {
    remotes.first().cloned().unwrap_or_default()
  };
  run_git_hook(cwd, &["push", "--set-upstream", &remote, branch])
}

fn diff_commit_or_push(input: &Value) -> PluginResult<Value> {
  let Some(object) = input.as_object() else {
    return Err(invalid("diff:commit-or-push"));
  };
  let cwd = cwd_string(object.get("cwd"), "diff:commit-or-push")?;
  let commit = required_bool(object, "commit", "diff:commit-or-push")?;
  let push = required_bool(object, "push", "diff:commit-or-push")?;
  if !commit && !push {
    return Err(invalid("diff:commit-or-push"));
  }
  let include_unstaged = match object.get("includeUnstaged") {
    None => false,
    Some(value) => value.as_bool().ok_or_else(|| invalid("diff:commit-or-push"))?,
  };
  let message = match object.get("message") {
    None => None,
    Some(value) => Some(
      value
        .as_str()
        .map(str::trim)
        .filter(|message| !message.is_empty())
        .ok_or_else(|| invalid("diff:commit-or-push"))?,
    ),
  };
  if commit && message.is_none() {
    return Err(invalid("diff:commit-or-push"));
  }

  let root = Path::new(cwd);
  let mut outputs = Vec::new();
  let mut committed = false;
  let mut commit_hash: Option<String> = None;
  if commit {
    if include_unstaged {
      stage_all(root)?;
    }
    let output = commit_changes(root, message.unwrap_or(""))?;
    outputs.push(output.trim().to_string());
    committed = true;
    let hash = run_git_safe(root, &["rev-parse", "--short", "HEAD"]);
    if !hash.is_empty() {
      commit_hash = Some(hash);
    }
  }
  let mut pushed = false;
  if push {
    let output = push_current_branch(root)?;
    if !output.trim().is_empty() {
      outputs.push(output.trim().to_string());
    }
    pushed = true;
  }
  let mut result = serde_json::Map::new();
  result.insert("committed".to_string(), Value::Bool(committed));
  result.insert("pushed".to_string(), Value::Bool(pushed));
  if let Some(hash) = commit_hash {
    result.insert("commit".to_string(), Value::String(hash));
  }
  result.insert(
    "output".to_string(),
    Value::String(outputs.into_iter().filter(|output| !output.is_empty()).collect::<Vec<_>>().join("\n")),
  );
  Ok(Value::Object(result))
}

#[derive(Clone, Copy)]
enum GitCapabilityKind {
  Watch,
  Unwatch,
  IsRepository,
  Init,
  Log,
  Branches,
  Checkout,
  DiffStats,
  DiffSessionStats,
  RunWorkspaceRevision,
  DiffRead,
  DiffStatus,
  DiffStage,
  DiffUnstage,
  DiffDiscardUnstaged,
  DiffCommitOrPush,
  DiffFilePatch,
  DiffReview,
}

struct GitCapability {
  kind: GitCapabilityKind,
  app: AppHandle,
  watchers: GitWatchEntries,
}

impl CapabilityImplementation for GitCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        GitCapabilityKind::Watch => watch_repo(&self.watchers, &self.app, &context),
        GitCapabilityKind::Unwatch => unwatch_repo(&self.watchers, &context),
        GitCapabilityKind::IsRepository => is_repository(&context),
        GitCapabilityKind::Init => init_repository(&context),
        GitCapabilityKind::Log => commit_log(&context),
        GitCapabilityKind::Branches => branches(&context),
        GitCapabilityKind::Checkout => checkout(&context),
        GitCapabilityKind::DiffStats => diff_stats(&context),
        GitCapabilityKind::DiffSessionStats => diff_session_stats(&context),
        GitCapabilityKind::RunWorkspaceRevision => run_workspace_revision(&context),
        GitCapabilityKind::DiffRead => diff_read(&context),
        GitCapabilityKind::DiffStatus => diff_status(&context),
        GitCapabilityKind::DiffStage => diff_file_action(&context, "stage"),
        GitCapabilityKind::DiffUnstage => diff_file_action(&context, "unstage"),
        GitCapabilityKind::DiffDiscardUnstaged => diff_file_action(&context, "discard"),
        GitCapabilityKind::DiffCommitOrPush => diff_commit_or_push(&context),
        GitCapabilityKind::DiffFilePatch => diff_file_patch(&context),
        GitCapabilityKind::DiffReview => diff_review(&context),
      }
    })
  }
}

pub struct GitPlugin {
  app: AppHandle,
  watchers: GitWatchEntries,
}

impl GitPlugin {
  pub fn new(app: AppHandle) -> Self {
    Self { app, watchers: Arc::new(Mutex::new(HashMap::new())) }
  }

  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: GIT_PLUGIN_ID.to_string(),
      name: "Modus Git".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Repository detection, history, branches, checkout, diff operations, and live filesystem refresh".to_string(),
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
          CAPABILITY_WATCH => GitCapabilityKind::Watch,
          CAPABILITY_UNWATCH => GitCapabilityKind::Unwatch,
          CAPABILITY_IS_REPOSITORY => GitCapabilityKind::IsRepository,
          CAPABILITY_INIT => GitCapabilityKind::Init,
          CAPABILITY_LOG => GitCapabilityKind::Log,
          CAPABILITY_BRANCHES => GitCapabilityKind::Branches,
          CAPABILITY_CHECKOUT => GitCapabilityKind::Checkout,
          CAPABILITY_DIFF_STATS => GitCapabilityKind::DiffStats,
          CAPABILITY_DIFF_SESSION_STATS => GitCapabilityKind::DiffSessionStats,
          CAPABILITY_RUN_WORKSPACE_REVISION => GitCapabilityKind::RunWorkspaceRevision,
          CAPABILITY_DIFF_READ => GitCapabilityKind::DiffRead,
          CAPABILITY_DIFF_STATUS => GitCapabilityKind::DiffStatus,
          CAPABILITY_DIFF_STAGE => GitCapabilityKind::DiffStage,
          CAPABILITY_DIFF_UNSTAGE => GitCapabilityKind::DiffUnstage,
          CAPABILITY_DIFF_DISCARD_UNSTAGED => GitCapabilityKind::DiffDiscardUnstaged,
          CAPABILITY_DIFF_COMMIT_OR_PUSH => GitCapabilityKind::DiffCommitOrPush,
          CAPABILITY_DIFF_FILE_PATCH => GitCapabilityKind::DiffFilePatch,
          CAPABILITY_DIFF_REVIEW => GitCapabilityKind::DiffReview,
          _ => unreachable!("unmapped git capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(GitCapability {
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

  fn watch_entry(root: &Path) -> GitWatchEntry {
    GitWatchEntry {
      ref_count: 1,
      git_dir: root.join(".git"),
      common_git_dir: root.join(".git"),
      watchers: Vec::new(),
      pending_kind: None,
      locked: false,
      worker: None,
    }
  }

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
  fn lists_local_remote_upstream_and_linked_worktree_branches() {
    let root = temp_root("branches");
    let repo = root.join("repo");
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.name", "Modus Test"]);
    git(&repo, &["config", "user.email", "modus@example.com"]);
    std::fs::write(repo.join("a.txt"), "one").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    git(&root, &["init", "--bare", "remote.git"]);
    git(&repo, &["remote", "add", "origin", remote.to_string_lossy().as_ref()]);
    git(&repo, &["push", "-u", "origin", "main"]);
    git(&repo, &["branch", "zeta"]);
    git(&repo, &["branch", "alpha"]);
    git(&repo, &["branch", "linked"]);
    git(&repo, &["worktree", "add", root.join("linked-worktree").to_string_lossy().as_ref(), "linked"]);
    git(&repo, &["remote", "set-head", "origin", "main"]);

    let result = branches(&Value::String(repo.to_string_lossy().to_string())).unwrap();
    assert_eq!(result["current"], "main");
    let local = result["local"].as_array().unwrap();
    let names = local.iter().map(|branch| branch["name"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(names, ["main", "alpha", "linked", "zeta"]);
    assert_eq!(local[0]["upstream"], "origin/main");
    assert!(local[0].get("worktreePath").is_none());
    assert_eq!(
      local[2]["worktreePath"],
      std::fs::canonicalize(root.join("linked-worktree")).unwrap().to_string_lossy().to_string()
    );
    let remote_names = result["remote"]
      .as_array()
      .unwrap()
      .iter()
      .map(|branch| branch["name"].as_str().unwrap())
      .collect::<Vec<_>>();
    assert!(remote_names.contains(&"origin/main"));
    assert!(!remote_names.contains(&"origin/HEAD"));
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn checks_out_local_remote_and_linked_worktree_branches() {
    let root = temp_root("checkout");
    let repo = root.join("repo");
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.name", "Modus Test"]);
    git(&repo, &["config", "user.email", "modus@example.com"]);
    std::fs::write(repo.join("a.txt"), "one").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    git(&root, &["init", "--bare", "remote.git"]);
    git(&repo, &["remote", "add", "origin", remote.to_string_lossy().as_ref()]);
    git(&repo, &["push", "-u", "origin", "main"]);

    git(&repo, &["branch", "side"]);
    let local = checkout(&serde_json::json!({"cwd": repo.to_string_lossy(), "name": "side"})).unwrap();
    assert_eq!(local["kind"], "ok");
    assert_eq!(git(&repo, &["branch", "--show-current"]), "side");

    git(&repo, &["switch", "main"]);
    git(&repo, &["switch", "-c", "feature"]);
    std::fs::write(repo.join("feature.txt"), "feature").unwrap();
    git(&repo, &["add", "feature.txt"]);
    git(&repo, &["commit", "-m", "feature"]);
    git(&repo, &["push", "-u", "origin", "feature"]);
    git(&repo, &["switch", "main"]);
    git(&repo, &["branch", "-D", "feature"]);
    let remote_checkout = checkout(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "name": "origin/feature",
      "remote": true,
    }))
    .unwrap();
    assert_eq!(remote_checkout["kind"], "ok");
    assert_eq!(git(&repo, &["branch", "--show-current"]), "feature");
    assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "@{upstream}"]), "origin/feature");

    git(&repo, &["switch", "main"]);
    git(&repo, &["branch", "linked"]);
    git(&repo, &["worktree", "add", root.join("linked-worktree").to_string_lossy().as_ref(), "linked"]);
    let linked = checkout(&serde_json::json!({"cwd": repo.to_string_lossy(), "name": "linked"})).unwrap();
    assert_eq!(linked["kind"], "worktree");
    assert_eq!(linked["branch"], "linked");
    assert_eq!(git(&repo, &["branch", "--show-current"]), "main");
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn summarizes_working_tree_stats() {
    let root = temp_root("stats");
    git(&root, &["init", "-b", "main"]);
    git(&root, &["config", "user.name", "Modus Test"]);
    git(&root, &["config", "user.email", "modus@example.com"]);
    std::fs::write(root.join("tracked.txt"), "one\n").unwrap();
    git(&root, &["add", "tracked.txt"]);
    git(&root, &["commit", "-m", "initial"]);
    std::fs::write(root.join("tracked.txt"), "one\ntwo\nthree").unwrap();
    std::fs::write(root.join("new.txt"), "new\nlines").unwrap();
    std::fs::write(root.join("binary.bin"), [0_u8, 1, 2]).unwrap();

    let result = diff_stats(&Value::String(root.to_string_lossy().to_string())).unwrap();
    assert_eq!(result["fileCount"], 3);
    assert_eq!(result["added"], 4);
    assert_eq!(result["removed"], 0);
    assert_eq!(result["truncated"], false);
    let files = result["files"].as_array().unwrap();
    assert_eq!(files[0]["path"], "binary.bin");
    assert_eq!(files[0]["binary"], true);
    assert_eq!(files[1]["path"], "new.txt");
    assert_eq!(files[1]["added"], 2);
    assert_eq!(files[2]["path"], "tracked.txt");
    assert_eq!(files[2]["added"], 2);
    assert!(diff_stats(&serde_json::json!({"cwd": root.to_string_lossy(), "base": "missing"})).is_ok());
    assert!(diff_stats(&serde_json::json!({"cwd": root.to_string_lossy(), "base": " "})).is_err());
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn stages_unstages_and_discards_tracked_changes() {
    let root = temp_root("file-actions");
    git(&root, &["init", "-b", "main"]);
    git(&root, &["config", "user.name", "Modus Test"]);
    git(&root, &["config", "user.email", "modus@example.com"]);
    std::fs::write(root.join("tracked.txt"), "one\n").unwrap();
    git(&root, &["add", "tracked.txt"]);
    git(&root, &["commit", "-m", "initial"]);
    std::fs::write(root.join("tracked.txt"), "two\n").unwrap();
    let input = serde_json::json!({"cwd": root.to_string_lossy(), "path": "tracked.txt"});
    assert_eq!(diff_file_action(&input, "stage").unwrap(), Value::Null);
    assert!(diff_file_action(&input, "discard").is_err());
    assert_eq!(diff_file_action(&input, "unstage").unwrap(), Value::Null);
    assert_eq!(diff_file_action(&input, "discard").unwrap(), Value::Null);
    assert_eq!(std::fs::read_to_string(root.join("tracked.txt")).unwrap(), "one\n");
    assert!(diff_file_action(&serde_json::json!({"cwd": root.to_string_lossy(), "path": "../x"}), "stage").is_err());
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn commits_and_pushes_with_hook_path() {
    let root = temp_root("commit-push");
    let repo = root.join("repo");
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.name", "Modus Test"]);
    git(&repo, &["config", "user.email", "modus@example.com"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    git(&root, &["init", "--bare", "remote.git"]);
    git(&repo, &["remote", "add", "origin", remote.to_string_lossy().as_ref()]);
    std::fs::write(repo.join("a.txt"), "two\n").unwrap();

    let result = diff_commit_or_push(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "message": "second commit",
      "commit": true,
      "push": true,
      "includeUnstaged": true,
    }))
    .unwrap();
    assert_eq!(result["committed"], true);
    assert_eq!(result["pushed"], true);
    assert!(result["commit"].as_str().is_some_and(|hash| !hash.is_empty()));
    assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "@{upstream}"]), "origin/main");
    assert_eq!(
      git(&repo, &["rev-parse", "HEAD"]),
      git(&repo, &["rev-parse", "origin/main"])
    );

    std::fs::write(repo.join("a.txt"), "three\n").unwrap();
    std::fs::write(repo.join("unstaged.txt"), "unstaged\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    let committed = diff_commit_or_push(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "message": "staged only",
      "commit": true,
      "push": false,
    }))
    .unwrap();
    assert_eq!(committed["committed"], true);
    let changes = list_changes(&repo).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0]["path"], "unstaged.txt");
    diff_commit_or_push(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "message": "include unstaged",
      "commit": true,
      "push": false,
      "includeUnstaged": true,
    }))
    .unwrap();
    assert!(list_changes(&repo).unwrap().is_empty());

    assert!(diff_commit_or_push(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "commit": false,
      "push": false,
    }))
    .is_err());
    assert!(diff_commit_or_push(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "commit": true,
      "push": false,
    }))
    .is_err());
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
  fn session_base_checkpoint_matches_current_cwd_and_excludes_restore_backups() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_agent_checkpoint_schema(&connection).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/target', 'target', 1, 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', '/target', 'idle', 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, cwd, commit_hash, kind, created_at) values ('backup', 's', '/target', 'h0', 'restore-backup', '2024-01-01T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, cwd, commit_hash, kind, created_at) values ('first', 's', '/target', 'h1', 'auto', '2024-01-01T00:00:01.000Z')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, cwd, commit_hash, kind, created_at) values ('second', 's', '/target', 'h2', 'auto', '2024-01-01T00:00:02.000Z')", []).unwrap();

    assert_eq!(
      session_base_checkpoint_in(&connection, "s").unwrap(),
      Some(("/target".to_string(), "h1".to_string()))
    );
    connection.execute("update agent_sessions set cwd = '/source' where id = 's'", []).unwrap();
    assert_eq!(session_base_checkpoint_in(&connection, "s").unwrap(), None);
  }

  #[test]
  fn creates_untracked_patch_like_the_diff_library() {
    assert_eq!(
      create_untracked_patch("a.txt", "hello\nworld\n"),
      "Index: a.txt\n===================================================================\n--- a.txt\n+++ a.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n"
    );
    assert!(create_untracked_patch("a.txt", "hello").ends_with("+hello\n\\ No newline at end of file\n"));
    assert_eq!(
      create_untracked_patch("a.txt", ""),
      "Index: a.txt\n===================================================================\n--- a.txt\n+++ a.txt\n"
    );
  }

  #[test]
  fn resolves_last_turn_comparison_states() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_agent_checkpoint_schema(&connection).unwrap();
    connection.execute_batch("create table if not exists agent_runs (id text primary key, session_id text not null references agent_sessions(id) on delete cascade, user_message_id text, prompt text not null, status text not null, model text, started_at text not null, completed_at text, error text)").unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/target', 'target', 1, 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', '/target', 'idle', 'now', 'now')", []).unwrap();
    assert_eq!(last_turn_comparison(&connection, "s", "/target").unwrap()["reason"], "no-turn");
    connection.execute("insert into agent_runs (id, session_id, prompt, status, started_at) values ('r', 's', 'run', 'completed', 'now')", []).unwrap();
    assert_eq!(last_turn_comparison(&connection, "s", "/target").unwrap()["reason"], "missing-start");
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, cwd, commit_hash, kind, created_at) values ('c1', 's', 'r', '/target', 'h1', 'auto', 'now')", []).unwrap();
    assert_eq!(last_turn_comparison(&connection, "s", "/target").unwrap()["reason"], "missing-end");
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, cwd, commit_hash, kind, created_at) values ('c2', 's', 'r', '/target', 'h2', 'turn-end', 'later')", []).unwrap();
    let ready = last_turn_comparison(&connection, "s", "/target").unwrap();
    assert_eq!(ready["state"], "ready");
    assert_eq!(ready["comparison"]["from"], "h1");
    assert_eq!(ready["comparison"]["to"], "h2");
    assert_eq!(ready["comparison"]["live"], false);
    assert_eq!(last_turn_comparison(&connection, "s", "/other").unwrap()["reason"], "worktree-mismatch");
  }

  #[test]
  fn reads_tracked_and_untracked_file_patches() {
    let root = temp_root("file-patch");
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init"]);
    git(&repo, &["config", "user.name", "Modus Test"]);
    git(&repo, &["config", "user.email", "modus@example.com"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
    let tracked = diff_file_patch(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "path": "a.txt",
      "target": {"type": "unstaged"},
      "untracked": false,
      "ignoreWhitespace": false,
    }))
    .unwrap();
    assert!(tracked["patch"].as_str().unwrap().contains("+two"));
    assert_eq!(tracked["truncated"], false);

    std::fs::write(repo.join("new.txt"), "new\n").unwrap();
    let untracked = diff_file_patch(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "path": "new.txt",
      "target": {"type": "unstaged"},
      "untracked": true,
      "ignoreWhitespace": false,
    }))
    .unwrap();
    assert_eq!(
      untracked["patch"].as_str().unwrap(),
      "Index: new.txt\n===================================================================\n--- new.txt\n+++ new.txt\n@@ -0,0 +1,1 @@\n+new\n"
    );
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn reviews_unstaged_tracked_and_untracked_files() {
    let root = temp_root("review");
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init"]);
    git(&repo, &["config", "user.name", "Modus Test"]);
    git(&repo, &["config", "user.email", "modus@example.com"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
    std::fs::write(repo.join("new.txt"), "new\n").unwrap();
    let review = diff_review(&serde_json::json!({
      "cwd": repo.to_string_lossy(),
      "target": {"type": "unstaged"},
    }))
    .unwrap();
    assert_eq!(review["state"], "ready");
    assert_eq!(review["totals"]["fileCount"], 2);
    assert_eq!(review["totals"]["added"], 2);
    let files = review["files"].as_array().unwrap();
    assert!(files.iter().any(|file| file["path"] == "a.txt" && file["status"] == "M" && file["added"] == 1));
    assert!(files.iter().any(|file| file["path"] == "new.txt" && file["status"] == "??" && file["untracked"] == true));
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn review_diff_drops_stat_only_entries_but_keeps_mode_changes() {
    let stat_only = ":100644 100644 df967b9 0000000 M\0roadmap.md\0";
    assert!(parse_review_diff(stat_only, false, true).is_empty());

    let mode_only = ":100644 100755 df967b9 0000000 M\0script.sh\0";
    let files = parse_review_diff(mode_only, false, true);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["path"], "script.sh");
    assert_eq!(files[0]["added"], 0);
    assert_eq!(files[0]["removed"], 0);
  }

  #[test]
  fn classifies_git_watch_paths_by_refresh_kind() {
    let root = Path::new("/repo");
    let entry = watch_entry(root);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/src/a.ts")), GitWatchKind::Working);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/index")), GitWatchKind::Index);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/index.lock")), GitWatchKind::Lock);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/HEAD")), GitWatchKind::Head);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/config")), GitWatchKind::Config);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/refs/heads/main")), GitWatchKind::Refs);
    assert_eq!(classify_git_path(&entry, Path::new("/repo/.git/refs/remotes/origin/main")), GitWatchKind::RemoteRefs);
  }

  #[test]
  fn more_specific_git_watch_kind_wins_and_ties_keep_current() {
    assert_eq!(merge_git_kind(Some(GitWatchKind::Working), GitWatchKind::Index), Some(GitWatchKind::Index));
    assert_eq!(merge_git_kind(Some(GitWatchKind::Head), GitWatchKind::RemoteRefs), Some(GitWatchKind::Head));
    assert_eq!(merge_git_kind(Some(GitWatchKind::Refs), GitWatchKind::Working), Some(GitWatchKind::Refs));
  }

  #[test]
  fn git_watch_flush_recovers_when_lock_release_event_is_missed() {
    let root = temp_root("watch-flush");
    std::fs::create_dir_all(root.join(".git")).unwrap();
    let mut entry = watch_entry(&root);
    entry.locked = true;
    entry.pending_kind = Some(GitWatchKind::Refs);

    assert_eq!(git_watch_flush_kind(&mut entry), Some(GitWatchKind::Index));
    assert!(!entry.locked);
    assert_eq!(entry.pending_kind, None);

    std::fs::write(root.join(".git/index.lock"), "").unwrap();
    entry.pending_kind = Some(GitWatchKind::Refs);
    assert_eq!(git_watch_flush_kind(&mut entry), None);
    assert!(entry.locked);
    assert_eq!(entry.pending_kind, Some(GitWatchKind::Refs));

    std::fs::remove_file(root.join(".git/index.lock")).unwrap();
    assert_eq!(git_watch_flush_kind(&mut entry), Some(GitWatchKind::Index));
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn manifest() {
    assert_eq!(GitPlugin::manifest_definition().provides.len(), 18);
  }
}
