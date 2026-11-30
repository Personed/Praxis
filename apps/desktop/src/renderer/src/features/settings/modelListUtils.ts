import type { ProviderModelConfig } from "../../../../shared/contracts";
import { type SettingsTextFn, settingsTextFor } from "../../lib/settingsText";
import { groupProviderModelsWithText } from "./providerModelGroupsModel";

export type ModelGroup = {
  id: string;
  title: string;
  description: string;
  models: ProviderModelConfig[];
};

export function groupProviderModels(
  models: ProviderModelConfig[],
  t: SettingsTextFn = settingsTextFor(),
): ModelGroup[] {
  return groupProviderModelsWithText(models, [
    {
      id: "enabled",
      title: t("settings.providers.groupEnabled"),
      description: t("settings.providers.groupEnabledDescription"),
    },
    {
      id: "thinking",
      title: t("settings.providers.groupThinking"),
      description: t("settings.providers.groupThinkingDescription"),
    },
    {
      id: "standard",
      title: t("settings.providers.groupStandard"),
      description: t("settings.providers.groupStandardDescription"),
    },
  ]);
}

export function modelResultLabel(count: number, t: SettingsTextFn = settingsTextFor()): string {
  return t.plural("settings.providers.modelResultLabel", count);
}
