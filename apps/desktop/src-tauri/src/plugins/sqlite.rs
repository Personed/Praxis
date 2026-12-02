use modus_plugin_core::{PluginError, Result as PluginResult};
use rusqlite::Connection;
use std::path::PathBuf;

pub fn database_path() -> PathBuf {
  crate::plugins::ui_language::user_data_dir().join("modus.sqlite")
}

pub fn connect() -> PluginResult<Connection> {
  let path = database_path();
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent)
      .map_err(|error| PluginError::execution(format!("could not create Praxis data directory: {error}")))?;
  }
  let connection = Connection::open_with_flags(
    path,
    rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE,
  )
  .map_err(|error| PluginError::execution(format!("could not open Praxis database: {error}")))?;
  connection
    .busy_timeout(std::time::Duration::from_secs(2))
    .map_err(|error| PluginError::execution(format!("could not configure Praxis database: {error}")))?;
  connection
    .pragma_update(None, "foreign_keys", true)
    .map_err(|error| PluginError::execution(format!("could not configure Praxis database: {error}")))?;
  Ok(connection)
}

/// Starts a `BEGIN IMMEDIATE` transaction so a read-modify-write takes the
/// write lock before it reads: the sidecar still writes the same database.
pub fn immediate_transaction(connection: &Connection) -> rusqlite::Result<rusqlite::Transaction<'_>> {
  rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)
}

#[cfg(test)]
mod tests {
  #[test]
  fn connections_enforce_foreign_keys() {
    let connection = super::connect().expect("connect");
    let enabled: i64 = connection
      .pragma_query_value(None, "foreign_keys", |row| row.get(0))
      .expect("read foreign_keys pragma");
    assert_eq!(enabled, 1);
  }

  #[test]
  fn immediate_transactions_take_the_write_lock_before_reading() {
    let path = std::env::temp_dir().join(format!("modus-immediate-{}.sqlite", crate::plugins::uuid::random_uuid()));
    let holder = rusqlite::Connection::open(&path).expect("open holder");
    let contender = rusqlite::Connection::open(&path).expect("open contender");
    contender.busy_timeout(std::time::Duration::ZERO).expect("busy timeout");
    let transaction = super::immediate_transaction(&holder).expect("begin immediate");
    let error = super::immediate_transaction(&contender).err().expect("second writer must wait");
    assert_eq!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy));
    drop(transaction);
    super::immediate_transaction(&contender).expect("lock released on rollback").commit().unwrap();
    let _ = std::fs::remove_file(&path);
  }
}
