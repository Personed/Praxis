import type { ModelProviderInfo, ProviderModelConfig } from "../../../../shared/contracts";
import { selectedThinkingLabel } from "../../lib/modelThinking";

export type ProviderStatus = "available" | "connected" | "error";
export type ModelFilter = "all" | "enabled" | "thinking";

export function providerStatus(
  provider: Pick<ModelProviderInfo, "error" | "configured" | "enabledModelCount">,
): ProviderStatus {
  if (provider.error) return "error";
  if (provider.configured || provider.enabledModelCount > 0) return "connected";
  return "available";
}

export function normalizeSearchValue(value: string): string {
  return value.trim().toLowerCase();
}

function haystack(values: Array<string | undefined>): string {
  return values.filter(Boolean).join(" ").toLowerCase();
}

export function providerMatchesQuery(provider: ModelProviderInfo, query: string): boolean {
  if (!query) return true;
  return haystack([
    provider.name,
    provider.id,
    provider.source,
    provider.baseUrl,
    provider.authSource,
    provider.authLabel,
    provider.modelCount.toString(),
    provider.enabledModelCount.toString(),
  ]).includes(query);
}

export function compareModelConfig(a: ProviderModelConfig, b: ProviderModelConfig): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
  if (a.reasoning !== b.reasoning) return a.reasoning ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function modelMatchesFilter(model: ProviderModelConfig, filter: ModelFilter): boolean {
  if (filter === "enabled") return model.enabled;
  if (filter === "thinking") return model.reasoning;
  return true;
}

export function modelMatchesQuery(model: ProviderModelConfig, query: string): boolean {
  if (!query) return true;
  return haystack([
    model.name,
    model.id,
    model.contextWindow?.toString(),
    model.maxTokens?.toString(),
    model.thinkingLevel,
    model.thinkingVariant,
    selectedThinkingLabel(model),
    ...(model.thinkingOptions?.flatMap((option) => [option.value, option.label]) ?? []),
    model.reasoning ? "thinking reasoning" : "standard",
  ]).includes(query);
}
