use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::Arc;

pub const GROUPS_MIGRATION_PLUGIN_ID: &str = "@modus/groups-migration";
pub const CAPABILITY_NOTICE: &str = "groups-migration.notice";
pub const CAPABILITY_DISMISS: &str = "groups-migration.dismiss";
pub const CAPABILITY_TRANSCRIPT: &str = "groups-migration.transcript";

const CAPABILITIES: [&str; 3] = [CAPABILITY_NOTICE, CAPABILITY_DISMISS, CAPABILITY_TRANSCRIPT];
const MARKER: &str = "migration.groups_to_projects.v1";
const NOTICE_SHOWN: &str = "migration.groups_to_projects.v1.notice_shown";

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::workspaces::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists app_settings (
         key text primary key,
         value text,
         updated_at text not null
       );
       create table if not exists agent_sessions (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         title text not null,
         cwd text not null,
         status text not null,
         created_at text not null,
         updated_at text not null
       );
       create table if not exists migrated_group_transcripts (
         session_id text primary key references agent_sessions(id) on delete cascade,
         group_id text not null,
         body_md text not null,
         checksum text not null,
         created_at text not null
       );
       create unique index if not exists idx_migrated_group_transcripts_group
         on migrated_group_transcripts(group_id);",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize groups migration state: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn read_setting(connection: &rusqlite::Connection, key: &str) -> PluginResult<Option<String>> {
  connection
    .query_row("select value from app_settings where key = ?1", [key], |row| row.get::<_, Option<String>>(0))
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read groups migration setting: {error}")))
    .map(Option::flatten)
}

fn migration_is_done(marker: &str) -> bool {
  serde_json::from_str::<Value>(marker)
    .ok()
    .and_then(|value| value.get("status")?.as_str().map(str::to_string))
    .as_deref()
    == Some("done")
}

fn notice_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let Some(marker) = read_setting(connection, MARKER)? else {
    return Ok(serde_json::json!({"migrated": false, "show": false, "groups": [], "backup": null}));
  };
  if !migration_is_done(&marker) {
    return Ok(serde_json::json!({"migrated": false, "show": false, "groups": [], "backup": null}));
  }
  let backup = serde_json::from_str::<Value>(&marker)
    .ok()
    .and_then(|value| value.get("backup").cloned())
    .unwrap_or(Value::Null);
  let shown = read_setting(connection, NOTICE_SHOWN)?.is_some();
  let mut statement = connection
    .prepare(
      "select t.group_id, t.session_id, s.title, s.workspace_id
       from migrated_group_transcripts t join agent_sessions s on s.id = t.session_id
       order by s.created_at, t.group_id",
    )
    .map_err(|error| PluginError::execution(format!("could not read migrated groups: {error}")))?;
  let groups = statement
    .query_map([], |row| {
      Ok(serde_json::json!({
        "groupId": row.get::<_, String>(0)?,
        "sessionId": row.get::<_, String>(1)?,
        "title": row.get::<_, String>(2)?,
        "workspaceId": row.get::<_, String>(3)?,
      }))
    })
    .map_err(|error| PluginError::execution(format!("could not read migrated groups: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read migrated groups: {error}")))?;
  Ok(serde_json::json!({
    "migrated": true,
    "show": !shown && !groups.is_empty(),
    "groups": groups,
    "backup": backup,
  }))
}

fn notice(_input: &Value) -> PluginResult<Value> {
  notice_in(&connect()?)
}

fn dismiss_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_schema(connection)?;
  connection
    .execute(
      "insert into app_settings (key, value, updated_at) values (?1, '1', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       on conflict(key) do update set value = '1', updated_at = excluded.updated_at",
      [NOTICE_SHOWN],
    )
    .map_err(|error| PluginError::execution(format!("could not dismiss groups migration notice: {error}")))?;
  Ok(Value::Null)
}

fn dismiss(_input: &Value) -> PluginResult<Value> {
  dismiss_in(&connect()?)
}

fn transcript_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let body = connection
    .query_row(
      "select body_md from migrated_group_transcripts where session_id = ?1",
      [session_id],
      |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read migrated transcript: {error}")))?;
  Ok(body.map(Value::String).unwrap_or(Value::Null))
}

fn transcript(input: &Value) -> PluginResult<Value> {
  let session_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("agent:migrated-group-transcript"))?;
  transcript_in(&connect()?, session_id)
}

#[derive(Clone, Copy)]
enum GroupsMigrationCapabilityKind {
  Notice,
  Dismiss,
  Transcript,
}

struct GroupsMigrationCapability {
  kind: GroupsMigrationCapabilityKind,
}

impl CapabilityImplementation for GroupsMigrationCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        GroupsMigrationCapabilityKind::Notice => notice(&context),
        GroupsMigrationCapabilityKind::Dismiss => dismiss(&context),
        GroupsMigrationCapabilityKind::Transcript => transcript(&context),
      }
    })
  }
}

pub struct GroupsMigrationPlugin;

impl GroupsMigrationPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: GROUPS_MIGRATION_PLUGIN_ID.to_string(),
      name: "Modus Groups Migration".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Groups migration notice and transcript capabilities".to_string(),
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

impl ModusPlugin for GroupsMigrationPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(GroupsMigrationCapability {
          kind: match *capability {
            CAPABILITY_NOTICE => GroupsMigrationCapabilityKind::Notice,
            CAPABILITY_DISMISS => GroupsMigrationCapabilityKind::Dismiss,
            _ => GroupsMigrationCapabilityKind::Transcript,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn seed(connection: &rusqlite::Connection) {
    ensure_schema(connection).unwrap();
    connection
      .execute(
        "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values ('w1', '/repo', 'repo', 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z')",
        [],
      )
      .unwrap();
    connection
      .execute(
        "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
         values ('s1', 'w1', 'Alpha (group room)', '/repo', 'done', '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z')",
        [],
      )
      .unwrap();
    connection
      .execute(
        "insert into migrated_group_transcripts (session_id, group_id, body_md, checksum, created_at)
         values ('s1', 'g1', '# Alpha\n\nShip it', 'sum', '2024-01-01T00:00:00.000Z')",
        [],
      )
      .unwrap();
    connection
      .execute(
        "insert into app_settings (key, value, updated_at) values (?1, ?2, '2024-01-01T00:00:00.000Z')",
        rusqlite::params![MARKER, r#"{"status":"done","backup":"/backup/pre-groups.db"}"#],
      )
      .unwrap();
  }

  #[test]
  fn reads_notice_transcript_and_dismisses_once() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    seed(&connection);
    let notice = notice_in(&connection).unwrap();
    assert_eq!(notice["migrated"], true);
    assert_eq!(notice["show"], true);
    assert_eq!(notice["backup"], "/backup/pre-groups.db");
    assert_eq!(notice["groups"][0]["sessionId"], "s1");
    assert_eq!(transcript_in(&connection, "s1").unwrap(), "# Alpha\n\nShip it");
    dismiss_in(&connection).unwrap();
    assert_eq!(notice_in(&connection).unwrap()["show"], false);
    assert_eq!(transcript_in(&connection, "missing").unwrap(), Value::Null);
  }

  #[test]
  fn absent_or_invalid_marker_is_not_migrated() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    assert_eq!(notice_in(&connection).unwrap()["migrated"], false);
    connection
      .execute(
        "insert into app_settings (key, value, updated_at) values (?1, 'bad', 'now')",
        [MARKER],
      )
      .unwrap();
    assert_eq!(notice_in(&connection).unwrap()["migrated"], false);
  }
}
