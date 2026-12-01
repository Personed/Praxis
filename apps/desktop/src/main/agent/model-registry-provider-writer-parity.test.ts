import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-model-registry/tests/fixtures/provider-writer-cases.json";
import {
  applyClientHeaderOverrides,
  customModelsJsonWithProvider,
  customProviderApiKeyReference,
  customProviderConfigFromJson,
  customProviderJsonConfig,
  migrateCustomProviderRuntimeConfigData,
  modelCompatibilityToJson,
  modelConfigWriteValues,
  normalizeCost,
  normalizeCustomModelInput,
  normalizeModelInputKinds,
  normalizeThinkingLevelMap,
  providerConfigWriteValues,
  providerProtocol,
  providerSortIndex,
  removeCustomModelsJsonData,
  resolveBaseUrlOverride,
  sanitizeHeaders,
  sanitizeProviderId,
  stripClientHeaderOverrides,
} from "./model-service";

function expectJson(actual: unknown, expected: unknown, label: string): void {
  expect(actual, label).toEqual(expected);
  expect(JSON.stringify(actual), `${label} key order`).toBe(JSON.stringify(expected));
}

describe("model provider writer Rust parity fixtures", () => {
  it("matches pure writer/config transformations", () => {
    for (const c of cases.providerIds) {
      try {
        expect(sanitizeProviderId(c.input)).toBe(c.output);
      } catch (error) {
        expect((error as Error).message).toBe(c.error);
      }
    }
    for (const c of cases.baseUrlOverride) {
      try {
        expect(resolveBaseUrlOverride(c.input ?? undefined) ?? null).toBe(c.output);
      } catch (error) {
        expect((error as Error).message).toBe(c.error);
      }
    }
    for (const c of cases.headers) expect(sanitizeHeaders(c.input) ?? null).toEqual(c.output);
    for (const c of cases.headerOverrides)
      expectJson(applyClientHeaderOverrides(c.api, c.headers) ?? null, c.output, "headers");
    for (const c of cases.stripHeaders)
      expectJson(stripClientHeaderOverrides(c.input) ?? null, c.output, "strip");
    for (const c of cases.thinkingMaps)
      expectJson(normalizeThinkingLevelMap(c.input as never) ?? null, c.output, "thinking");
    for (const c of cases.inputKinds)
      expect(normalizeModelInputKinds(c.input as never)).toEqual(c.output);
    for (const c of cases.costs) expectJson(normalizeCost(c.input), c.output, "cost");
    for (const c of cases.compatibility)
      expectJson(modelCompatibilityToJson(c.input as never) ?? null, c.output, "compat");
    for (const c of cases.apiKeys) expect(customProviderApiKeyReference(c.provider)).toBe(c.output);
    for (const c of cases.providerProtocol)
      expect(providerProtocol(c.input as never)).toBe(c.output);
    for (const c of cases.normalizeCustomModel)
      expectJson(normalizeCustomModelInput(c.input as never), c.output, "normalize model");
    for (const c of cases.customProviderJsonConfig)
      expectJson(
        customProviderJsonConfig(c.provider, c.input as never, c.models as never),
        c.output,
        "json config",
      );
    for (const c of cases.runtimeMutation)
      expectJson(
        customModelsJsonWithProvider(c.content, c.provider, c.config as never),
        c.outputData,
        "mutation",
      );
    for (const c of cases.removeRuntime)
      expectJson(removeCustomModelsJsonData(c.content, c.provider), c.output, "remove runtime");
    for (const c of cases.migration)
      expectJson(migrateCustomProviderRuntimeConfigData(c.content), c.output, "migration");
    for (const c of cases.configFromJson)
      expectJson(
        customProviderConfigFromJson(c.provider, c.stored as never) ?? null,
        c.output,
        "config read",
      );
    for (const c of cases.providerWrite)
      expectJson(
        providerConfigWriteValues(c.input as never, c.existing as never),
        c.output,
        "provider write",
      );
    for (const c of cases.modelWrite)
      expectJson(
        modelConfigWriteValues(c.input as never, c.existing as never),
        c.output,
        "model write",
      );
    for (const c of cases.sortIndex) expect(providerSortIndex(c.provider)).toBe(c.output);
  });
});
