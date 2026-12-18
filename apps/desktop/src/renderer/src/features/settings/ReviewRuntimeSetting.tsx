import { useEffect, useState } from "react";
import type { ModusApi } from "../../../../preload/types";
import { useSettingsText } from "../../lib/settingsText";
import { SwitchControl } from "./form-controls";
import { SettingsRow } from "./settings-layout";

export function ReviewRuntimeSetting() {
  const t = useSettingsText();
  const [config, setConfig] =
    useState<Awaited<ReturnType<ModusApi["review"]["getRuntimeConfig"]>>>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = t("settings.general.prepareReviewRuntime");

  useEffect(() => {
    let active = true;
    void window.modus.review.getRuntimeConfig().then(
      (value: Awaited<ReturnType<ModusApi["review"]["getRuntimeConfig"]>>) => {
        if (active) setConfig(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function change(enabled: boolean) {
    if (!config || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      setConfig(await window.modus.review.setRuntimeConfig({ ...config, enabled }));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsRow
      title={title}
      notice={failed ? t("settings.general.reviewRuntimeError") : undefined}
      noticeTone="danger"
      control={
        <SwitchControl
          ariaLabel={title}
          checked={config?.enabled ?? false}
          disabled={saving || !config}
          onCheckedChange={(value) => void change(value)}
        />
      }
    />
  );
}
