import type { ProviderModelConfig } from "../../../../shared/contracts";

export type ProviderModelGroupText = {
  id: "enabled" | "thinking" | "standard";
  title: string;
  description: string;
};

/** Group models by availability kind, preserving input order inside each group. */
export function groupProviderModelsWithText(
  models: ProviderModelConfig[],
  groupTexts: readonly ProviderModelGroupText[],
): Array<ProviderModelGroupText & { models: ProviderModelConfig[] }> {
  const enabled = models.filter((model) => model.enabled);
  const thinking = models.filter((model) => !model.enabled && model.reasoning);
  const standard = models.filter((model) => !model.enabled && !model.reasoning);
  const buckets = { enabled, thinking, standard };

  return groupTexts
    .map((group) => ({ ...group, models: buckets[group.id] }))
    .filter((group) => group.models.length > 0);
}
