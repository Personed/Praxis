//! One-shot Electron userData handoff into the Tauri user data directory.
//!
//! The copy is deliberately selective: application state is merged without
//! overwriting existing Tauri files, while Electron/Chromium caches and
//! updater/REA transient directories are left behind. `remote-browser` and
//! Electron `Partitions` are intentionally absent: the current CDP browser
//! contexts are non-persistent/incognito-like Chromium state, and Electron's
//! per-workspace partition layout cannot be consumed by that browser profile.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const MARKER: &str = ".electron-migration-complete";

/// Durable state present in Electron `userData`. Directory entries merge
/// recursively; file entries copy only when the target does not already exist.
const MIGRATED_ENTRIES: &[&str] = &[
    ".storage-key",
    "modus.sqlite",
    "plugins.db",
    "ui-language.json",
    "appearance.json",
    "tool-filter.json",
    "pi-agent",
    "pi-sessions",
    "plans",
    "backups",
    "inbox-chats",
    "migrated-groups",
    "composio",
    "models",
    "browser-screenshots",
];

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    pub copied: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

impl MigrationReport {
    fn error(&mut self, path: &Path, error: &io::Error) {
        self.errors.push(format!("{}: {error}", path.display()));
    }
}

/// Electron's packaged userData directory for `@modus/desktop`.
pub fn electron_user_data_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        return std::env::var_os("APPDATA")
            .map(|base| PathBuf::from(base).join("@modus").join("desktop"));
    }
    #[cfg(target_os = "macos")]
    {
        return dirs::home_dir().map(|home| {
            home.join("Library")
                .join("Application Support")
                .join("@modus")
                .join("desktop")
        });
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        return dirs::home_dir().map(|home| home.join(".config").join("@modus").join("desktop"));
    }
}

fn same_directory(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

fn copy_file_once(source: &Path, target: &Path, report: &mut MigrationReport) {
    if target.exists() {
        report.skipped += 1;
        return;
    }
    if let Some(parent) = target.parent()
        && let Err(error) = fs::create_dir_all(parent)
    {
        report.error(parent, &error);
        return;
    }
    let result = (|| -> io::Result<u64> {
        let mut input = fs::File::open(source)?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)?;
        io::copy(&mut input, &mut output)
    })();
    match result {
        Ok(_) => report.copied += 1,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => report.skipped += 1,
        Err(error) => {
            let _ = fs::remove_file(target);
            report.error(source, &error);
        }
    }
}

fn copy_sqlite_group(base: &str, source_root: &Path, target_root: &Path, report: &mut MigrationReport) {
    let names = [
        base.to_string(),
        format!("{base}-wal"),
        format!("{base}-shm"),
        format!("{base}-journal"),
    ];
    if !source_root.join(base).is_file() || names.iter().any(|name| target_root.join(name).exists()) {
        report.skipped += 1;
        return;
    }
    for name in names {
        copy_entry(&source_root.join(&name), &target_root.join(&name), report);
    }
}

fn copy_entry(source: &Path, target: &Path, report: &mut MigrationReport) {
    let Ok(metadata) = fs::symlink_metadata(source) else {
        return;
    };
    if metadata.file_type().is_symlink() {
        report.skipped += 1;
        return;
    }
    if metadata.is_dir() {
        if target.exists() && !target.is_dir() {
            report.skipped += 1;
            return;
        }
        if let Err(error) = fs::create_dir_all(target) {
            report.error(target, &error);
            return;
        }
        let entries = match fs::read_dir(source) {
            Ok(entries) => entries,
            Err(error) => {
                report.error(source, &error);
                return;
            }
        };
        for entry in entries.flatten() {
            copy_entry(&entry.path(), &target.join(entry.file_name()), report);
        }
        return;
    }
    if metadata.is_file() {
        copy_file_once(source, target, report);
    }
}

/// Merge the Electron state into `target` once. Existing target files always
/// win. A marker prevents later runs from resurrecting state a user deleted.
pub fn migrate_electron_user_data(source: &Path, target: &Path) -> io::Result<MigrationReport> {
    let mut report = MigrationReport::default();
    if !source.is_dir() || same_directory(source, target) || target.join(MARKER).exists() {
        return Ok(report);
    }
    fs::create_dir_all(target)?;
    for entry in MIGRATED_ENTRIES {
        if matches!(*entry, "modus.sqlite" | "plugins.db") {
            copy_sqlite_group(entry, source, target, &mut report);
        } else {
            copy_entry(&source.join(entry), &target.join(entry), &mut report);
        }
    }
    if report.errors.is_empty() {
        fs::write(target.join(MARKER), b"done\n")?;
    }
    Ok(report)
}

/// Startup handoff. Migration errors are non-fatal: the app must still boot,
/// and the unmarked migration can retry on the next launch.
pub fn migrate_before_state_reads() -> MigrationReport {
    let target = crate::plugins::ui_language::user_data_dir();
    let Some(source) = electron_user_data_dir() else {
        return MigrationReport::default();
    };
    match migrate_electron_user_data(&source, &target) {
        Ok(report) => report,
        Err(error) => MigrationReport {
            errors: vec![format!("{}: {error}", target.display())],
            ..MigrationReport::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "modus-electron-migration-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let source = root.join("source");
        let target = root.join("target");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&target).unwrap();
        (source, target)
    }

    #[test]
    fn copies_required_state_without_overwriting_existing_target() {
        let (source, target) = fixture("merge");
        fs::create_dir_all(source.join("pi-agent").join("nested")).unwrap();
        fs::write(
            source.join("pi-agent").join("nested").join("auth.json"),
            "new",
        )
        .unwrap();
        fs::write(source.join("modus.sqlite"), "electron-db").unwrap();
        fs::write(source.join("modus.sqlite-wal"), "electron-wal").unwrap();
        fs::write(source.join("ui-language.json"), "{}").unwrap();
        fs::write(target.join("modus.sqlite"), "tauri-db").unwrap();

        let report = migrate_electron_user_data(&source, &target).unwrap();

        assert_eq!(
            fs::read_to_string(target.join("modus.sqlite")).unwrap(),
            "tauri-db"
        );
        assert_eq!(
            fs::read_to_string(target.join("pi-agent").join("nested").join("auth.json")).unwrap(),
            "new"
        );
        assert!(!target.join("modus.sqlite-wal").exists());
        assert!(target.join("ui-language.json").exists());
        assert!(target.join(MARKER).exists());
        assert!(report.copied >= 2);
        assert!(report.skipped >= 1);
        assert!(report.errors.is_empty());
    }

    #[test]
    fn marker_prevents_resurrecting_deleted_state() {
        let (source, target) = fixture("once");
        fs::write(source.join("appearance.json"), "{}").unwrap();
        fs::write(target.join(MARKER), "done\n").unwrap();

        let report = migrate_electron_user_data(&source, &target).unwrap();

        assert!(!target.join("appearance.json").exists());
        assert_eq!(report, MigrationReport::default());
    }

    #[test]
    fn ignores_transient_electron_cache_entries() {
        let (source, target) = fixture("transient");
        fs::create_dir_all(source.join("Cache")).unwrap();
        fs::create_dir_all(source.join("updater")).unwrap();
        fs::create_dir_all(source.join("local-models")).unwrap();
        fs::create_dir_all(source.join("rea")).unwrap();
        fs::create_dir_all(source.join("Partitions")).unwrap();
        fs::write(source.join("Cache").join("blob"), "cache").unwrap();
        fs::write(source.join("updater").join("restore"), "transient").unwrap();
        fs::write(source.join("local-models").join("cache"), "cache").unwrap();

        migrate_electron_user_data(&source, &target).unwrap();

        assert!(!target.join("Cache").exists());
        assert!(!target.join("updater").exists());
        assert!(!target.join("local-models").exists());
        assert!(!target.join("rea").exists());
        assert!(!target.join("Partitions").exists());
    }

    #[test]
    fn migrates_browser_artifacts_but_not_remote_chromium_profile() {
        let (source, target) = fixture("browser");
        fs::create_dir_all(source.join("remote-browser").join("Default")).unwrap();
        fs::create_dir_all(source.join("browser-screenshots")).unwrap();
        fs::write(
            source.join("remote-browser").join("Default").join("Cookies"),
            "cookies",
        )
        .unwrap();
        fs::write(source.join("browser-screenshots").join("tab.png"), "png").unwrap();
        fs::write(source.join("tool-filter.json"), "{}").unwrap();

        migrate_electron_user_data(&source, &target).unwrap();

        assert!(!target.join("remote-browser").exists());
        assert!(target.join("browser-screenshots").join("tab.png").exists());
        assert!(target.join("tool-filter.json").exists());
    }
}
