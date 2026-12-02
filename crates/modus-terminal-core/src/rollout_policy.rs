//! Pure rollout policy for selecting the live terminal owner.
//!
//! The policy is IO-free: the host supplies the raw environment value and the
//! target platform, and this module returns the owner mode plus bounded
//! metadata safe to log. Raw override values are never retained or emitted.

/// Terminal owner implementation selected for production terminal operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalOwnerMode {
    Rust,
    Legacy,
}

impl TerminalOwnerMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rust => "rust",
            Self::Legacy => "legacy",
        }
    }
}

/// Bounded target-platform rollout bucket. Architecture is part of the bucket
/// because Windows-first rollout is explicitly limited to x64.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalRolloutPlatform {
    WindowsX64,
    MacOsX64,
    MacOsArm64,
    LinuxX64,
    Other,
}

impl TerminalRolloutPlatform {
    pub fn from_os_arch(os: &str, arch: &str) -> Self {
        match (os, arch) {
            ("windows", "x86_64") => Self::WindowsX64,
            ("macos", "x86_64") => Self::MacOsX64,
            ("macos", "aarch64") => Self::MacOsArm64,
            ("linux", "x86_64") => Self::LinuxX64,
            _ => Self::Other,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::WindowsX64 => "windows-x64",
            Self::MacOsX64 => "macos-x64",
            Self::MacOsArm64 => "macos-arm64",
            Self::LinuxX64 => "linux-x64",
            Self::Other => "other",
        }
    }
}

/// How `MODUS_TERMINAL_OWNER` influenced the decision. Invalid input is only a
/// classification; the exact value is intentionally unavailable for logging.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalOwnerOverride {
    Absent,
    ExplicitRust,
    ExplicitLegacy,
    InvalidEmpty,
    InvalidNonEmpty,
}

impl TerminalOwnerOverride {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::ExplicitRust => "explicit-rust",
            Self::ExplicitLegacy => "explicit-legacy",
            Self::InvalidEmpty => "invalid-empty",
            Self::InvalidNonEmpty => "invalid-non-empty",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalOwnerRolloutDecision {
    pub mode: TerminalOwnerMode,
    pub platform_default: TerminalOwnerMode,
    pub platform: TerminalRolloutPlatform,
    pub override_kind: TerminalOwnerOverride,
    /// True when the host must emit a bounded invalid-override diagnostic.
    pub invalid_override: bool,
}

/// Default production owner for a platform before explicit overrides.
pub fn terminal_owner_platform_default(platform: TerminalRolloutPlatform) -> TerminalOwnerMode {
    match platform {
        TerminalRolloutPlatform::WindowsX64 => TerminalOwnerMode::Rust,
        TerminalRolloutPlatform::MacOsX64
        | TerminalRolloutPlatform::MacOsArm64
        | TerminalRolloutPlatform::LinuxX64
        | TerminalRolloutPlatform::Other => TerminalOwnerMode::Legacy,
    }
}

/// Resolve `MODUS_TERMINAL_OWNER` exactly as production rollout policy:
/// absent or invalid uses the platform default, `rust` is an explicit opt-in on
/// every platform, and `legacy` is an explicit opt-out everywhere.
pub fn terminal_owner_rollout_decision(
    value: Option<&str>,
    os: &str,
    arch: &str,
) -> TerminalOwnerRolloutDecision {
    let platform = TerminalRolloutPlatform::from_os_arch(os, arch);
    let platform_default = terminal_owner_platform_default(platform);
    let (mode, override_kind, invalid_override) = match value {
        None => (platform_default, TerminalOwnerOverride::Absent, false),
        Some("rust") => (
            TerminalOwnerMode::Rust,
            TerminalOwnerOverride::ExplicitRust,
            false,
        ),
        Some("legacy") => (
            TerminalOwnerMode::Legacy,
            TerminalOwnerOverride::ExplicitLegacy,
            false,
        ),
        Some("") => (platform_default, TerminalOwnerOverride::InvalidEmpty, true),
        Some(_) => (
            platform_default,
            TerminalOwnerOverride::InvalidNonEmpty,
            true,
        ),
    };
    TerminalOwnerRolloutDecision {
        mode,
        platform_default,
        platform,
        override_kind,
        invalid_override,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decision(value: Option<&str>, os: &str, arch: &str) -> TerminalOwnerRolloutDecision {
        terminal_owner_rollout_decision(value, os, arch)
    }

    #[test]
    fn absent_owner_defaults_to_rust_only_on_windows_x64() {
        assert_eq!(
            decision(None, "windows", "x86_64").mode,
            TerminalOwnerMode::Rust
        );
        for (os, arch) in [
            ("windows", "aarch64"),
            ("macos", "x86_64"),
            ("macos", "aarch64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
            ("freebsd", "x86_64"),
        ] {
            assert_eq!(
                decision(None, os, arch).mode,
                TerminalOwnerMode::Legacy,
                "{os}/{arch}"
            );
        }
    }

    #[test]
    fn explicit_rust_and_legacy_win_on_every_platform() {
        for (os, arch) in [
            ("windows", "x86_64"),
            ("macos", "x86_64"),
            ("macos", "aarch64"),
            ("linux", "x86_64"),
        ] {
            assert_eq!(
                decision(Some("rust"), os, arch).mode,
                TerminalOwnerMode::Rust
            );
            assert_eq!(
                decision(Some("legacy"), os, arch).mode,
                TerminalOwnerMode::Legacy
            );
        }
    }

    #[test]
    fn invalid_values_fall_back_to_platform_default_with_bounded_diagnostic() {
        for value in ["", "Rust", "true", " reverse "] {
            let windows = decision(Some(value), "windows", "x86_64");
            assert_eq!(windows.mode, TerminalOwnerMode::Rust);
            assert!(windows.invalid_override);
            assert_ne!(windows.override_kind, TerminalOwnerOverride::Absent);

            let mac = decision(Some(value), "macos", "aarch64");
            assert_eq!(mac.mode, TerminalOwnerMode::Legacy);
            assert!(mac.invalid_override);
        }
        assert_eq!(
            decision(Some(""), "linux", "x86_64").override_kind,
            TerminalOwnerOverride::InvalidEmpty
        );
        assert_eq!(
            decision(Some("Rust"), "linux", "x86_64").override_kind,
            TerminalOwnerOverride::InvalidNonEmpty
        );
    }

    #[test]
    fn rollout_metadata_is_bounded_and_stable() {
        let decision = decision(Some("secret-like-invalid-value"), "linux", "x86_64");
        assert_eq!(decision.platform.as_str(), "linux-x64");
        assert_eq!(decision.override_kind.as_str(), "invalid-non-empty");
        assert_eq!(decision.mode.as_str(), "legacy");
        assert_eq!(decision.platform_default.as_str(), "legacy");
    }
}
