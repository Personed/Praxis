import { app } from "electron";
import { resolveUiLanguage } from "../../shared/ui-language";
import { createUiLanguageStore } from "./ui-language-store";

/**
 * `Intl` / catalog tag of the current app language for the remaining Node
 * services. The Rust shell owns the preference; read it from the shared file
 * each time so dialogs and notifications follow live changes without an IPC
 * backchannel.
 */
export function currentUiLocale(): string | undefined {
  try {
    const preference = createUiLanguageStore(app.getPath("userData")).read();
    const preferred = app.getPreferredSystemLanguages?.() ?? [];
    const systemLocales = preferred.length > 0 ? preferred : [app.getLocale()];
    return resolveUiLanguage(preference, systemLocales).intlLocale;
  } catch {
    return undefined;
  }
}
