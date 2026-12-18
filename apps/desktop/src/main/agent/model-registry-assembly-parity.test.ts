import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { beforeAll, describe, expect, it, vi } from "vitest";
import nativeManifestFixture from "../../../../../crates/modus-model-registry/tests/fixtures/native-provider-manifest.json";
import { parseModelCatalog } from "./model-catalog-service";
import { nativeProviderManifest } from "./providers/native-provider-manifest";

const fixturePath = new URL(
  "../../../../../crates/modus-model-registry/tests/fixtures/registry-assembly.json",
  import.meta.url,
);
const updateFixture = process.env.UPDATE_MODEL_REGISTRY_FIXTURES === "1";
let service: typeof import("./model-service");

vi.mock("electron", () => ({ app: { getPath: () => tmpdir() } }));

beforeAll(async () => {
  service = await import("./model-service");
}, 60_000);

type Case = {
  name: string;
  catalog: unknown;
  // biome-ignore lint/suspicious/noExplicitAny: heterogeneous provider_configs fixture rows
  localRows: Record<string, any>;
  modelsJson: ReturnType<typeof service.parseCustomModelsJsonText> | null;
  antigravityHasProjectId: boolean;
  inspect: string[];
  expected?: unknown;
};

function assemble(testCase: Case): unknown {
  const dir = mkdtempSync(join(tmpdir(), "modus-registry-assembly-"));
  const modelsPath = join(dir, "models.json");
  if (testCase.modelsJson) writeFileSync(modelsPath, JSON.stringify(testCase.modelsJson));
  const authStorage = AuthStorage.inMemory();
  const registry = ModelRegistry.create(authStorage, modelsPath);
  expect(registry.getError()).toBeUndefined();
  const catalog = parseModelCatalog(testCase.catalog);
  const bundled = ModelRegistry.inMemory(authStorage).getAll();
  try {
    service.assertNoNativeProviderCollisionsFor(bundled, catalog);
    const configs = service.catalogProviderConfigsFor(
      bundled,
      authStorage.getOAuthProviders(),
      catalog,
      (provider) => testCase.localRows[provider],
      testCase.modelsJson ?? {},
    );
    for (const [provider, config] of configs) registry.registerProvider(provider, config);
    const natives = service.nativeProviderRegistrations(
      testCase.antigravityHasProjectId ? "project" : null,
    );
    for (const [provider, config] of natives) {
      // Production registers the live Antigravity OAuth provider; only its presence matters here.
      registry.registerProvider(
        provider,
        provider === "antigravity" ? { ...config, apiKey: "oauth" } : config,
      );
    }
    const models = registry.getAll();
    const providers = new Set(configs.map(([provider]) => provider));
    return JSON.parse(
      JSON.stringify({
        catalogConfigs: configs.map(([provider, config]) => [
          provider,
          { ...config, ...(config.oauth ? { oauth: true } : {}) },
        ]),
        providerOrder: [...new Set(models.map((model) => model.provider))],
        models: models.filter((model) => testCase.inspect.includes(model.provider)),
        reasoningCapabilities: Object.fromEntries(
          service.catalogReasoningCapabilitiesFor(catalog, providers),
        ),
      }),
    );
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

describe("Rust model registry assembly parity", () => {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    oauthProviderIds: string[];
    cases: Case[];
  };

  it("uses the registered OAuth providers and native manifest the fixtures assume", () => {
    const ids = AuthStorage.inMemory()
      .getOAuthProviders()
      .map(({ id }) => id);
    expect([...ids, "antigravity"]).toStrictEqual(fixture.oauthProviderIds);
    expect(JSON.parse(JSON.stringify(nativeProviderManifest))).toStrictEqual(nativeManifestFixture);
  });

  it("matches the live pi ModelRegistry for every fixture case", () => {
    for (const testCase of fixture.cases) {
      const actual = assemble(testCase);
      if (updateFixture) testCase.expected = actual;
      else expect(actual, testCase.name).toStrictEqual(testCase.expected);
    }
    if (updateFixture) writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`);
  });
});
