import type { PersonalizationState } from "../../../../../shared/contracts";
import type { SettingsTextKey } from "../../../../../shared/settings-text";

/**
 * Pure personalization settings panel model. Draft editing, save acceptance,
 * dirty gating and status projection are renderer-agnostic; IPC, localization,
 * file opening and React state remain host-owned. Mirrored by
 * `modus_ui_contracts::personalization_settings` and validated against
 * `ui-contracts/settings/personalization.cases.json`.
 */

export function personalizationInitialDraft(state: PersonalizationState): string {
  return state.content;
}

export function personalizationDirty(stateContent: string, draft: string): boolean {
  return draft !== stateContent;
}

/** Editing the draft always clears a previously shown save message. */
export function personalizationEditMessage(message: SettingsTextKey | undefined): undefined {
  void message;
  return undefined;
}

/** After a save is accepted, the persisted content becomes the draft and the saved message shows. */
export function personalizationSaveAccepted(next: PersonalizationState): {
  draft: string;
  message: SettingsTextKey;
} {
  return { draft: next.content, message: "settings.appearance.saved" };
}

export function personalizationSaveDisabled(input: {
  dirty: boolean;
  loading: boolean;
  saving: boolean;
}): boolean {
  return !input.dirty || input.loading || input.saving;
}

/** While loading, the textarea renders empty instead of a stale draft. */
export function personalizationTextareaValue(loading: boolean, draft: string): string {
  return loading ? "" : draft;
}

export function personalizationStatusKeys(overrideActive: boolean): {
  fileKey: SettingsTextKey;
  statusKey: SettingsTextKey;
} {
  return overrideActive
    ? {
        fileKey: "settings.appearance.fileOverride",
        statusKey: "settings.appearance.statusActive",
      }
    : {
        fileKey: "settings.appearance.fileBase",
        statusKey: "settings.appearance.statusInactive",
      };
}
