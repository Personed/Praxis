//! Pure personalization settings panel model. Draft editing, save acceptance,
//! dirty gating and status projection are renderer-agnostic; IPC, localization,
//! file opening and host state remain host-bound. Mirrors
//! `features/settings/sections/personalizationModel.ts` and is validated
//! against `ui-contracts/settings/personalization.cases.json` on both sides.

/// Initial draft mirrors the persisted content exactly and starts clean.
pub fn personalization_initial_draft(content: &str) -> String {
    content.to_string()
}

pub fn personalization_dirty(state_content: &str, draft: &str) -> bool {
    draft != state_content
}

/// Editing the draft always clears a previously shown save message.
pub fn personalization_edit_clears_message() -> Option<&'static str> {
    None
}

/// After a save is accepted, the persisted content becomes the draft and the
/// saved message key shows.
pub fn personalization_save_accepted(content: &str) -> (String, &'static str) {
    (content.to_string(), "settings.appearance.saved")
}

pub fn personalization_save_disabled(dirty: bool, loading: bool, saving: bool) -> bool {
    !dirty || loading || saving
}

/// While loading, the textarea renders empty instead of a stale draft.
pub fn personalization_textarea_value<'a>(loading: bool, draft: &'a str) -> &'a str {
    if loading { "" } else { draft }
}

/// Which localized keys the file/status pills present for the override state.
pub fn personalization_status_keys(override_active: bool) -> (&'static str, &'static str) {
    if override_active {
        (
            "settings.appearance.fileOverride",
            "settings.appearance.statusActive",
        )
    } else {
        (
            "settings.appearance.fileBase",
            "settings.appearance.statusInactive",
        )
    }
}
