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
      .map_err(|error| PluginError::execution(format!("could not create Modus data directory: {error}")))?;
  }
  let connection = Connection::open_with_flags(
    path,
    rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE,
  )
  .map_err(|error| PluginError::execution(format!("could not open Modus database: {error}")))?;
  connection
    .busy_timeout(std::time::Duration::from_secs(2))
    .map_err(|error| PluginError::execution(format!("could not configure Modus database: {error}")))?;
  Ok(connection)
}
