import { useEffect, useState } from "react";
import { useSettingsText } from "../../lib/settingsText";
import { SwitchControl } from "./form-controls";
import { SettingsRow } from "./settings-layout";

/**
 * Explicit opt-in for adaptive read-only specialist auto-spawn. Default off.
 * The user-selected model stays unchanged; dispatches are audited with threshold and latency.
 */
export function AdaptiveAutoSpawnSetting() {
  const t = useSettingsText();
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const title = t("settings.general.adaptiveAutoSpawnTitle");

  useEffect(() => {
    let cancelled = false;
    window.modus.permission
      .getAdaptiveAutoSpawn()
      .then((value: boolean) => {
        if (!cancelled) setEnabled(value);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggle(next: boolean): Promise<void> {
    setSaving(true);
    setError(undefined);
    try {
      setEnabled(await window.modus.permission.setAdaptiveAutoSpawn({ enabled: next }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsRow
      control={
        <SwitchControl
          ariaLabel={title}
          checked={enabled}
          disabled={saving}
          onCheckedChange={(checked) => void toggle(checked)}
        />
      }
      notice={error}
      noticeTone="danger"
      title={title}
    />
  );
}
