import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OAuthProviderInterface } from "@earendil-works/pi-ai/oauth";
import { resetOAuthProviders } from "@earendil-works/pi-ai/oauth";
import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseModelCatalog } from "./model-catalog-service";

const fixturePath = new URL(
  "../../../../../crates/modus-model-registry/tests/fixtures/registry-persistence.json",
  import.meta.url,
);
const updateFixture = process.env.UPDATE_MODEL_REGISTRY_FIXTURES === "1";
const MODELS_JSON = "<models.json>";
let service: typeof import("./model-service");

vi.mock("electron", () => ({ app: { getPath: () => tmpdir() } }));

beforeAll(async () => {
  service = await import("./model-service");
}, 60_000);

type Case = {
  name: string;
  modelsJsonText: string | null;
  auth: Record<string, unknown>;
  env: Record<string, string>;
  catalog: unknown;
  // biome-ignore lint/suspicious/noExplicitAny: heterogeneous provider_configs fixture rows
  localRows: Record<string, any>;
  antigravityHasProjectId: boolean;
  inspect: string[];
  statusProviders: string[];
  vertexAdcCredentials: boolean;
  syntaxError?: boolean;
  expected?: unknown;
};

// Stand-in for the live Antigravity OAuth provider; only its registration and name matter here.
const antigravityOAuth: Omit<OAuthProviderInterface, "id"> = {
  name: "Antigravity",
  login: async () => {
    throw new Error("not used");
  },
  refreshToken: async (credentials) => credentials,
  getApiKey: (credentials) => credentials.access,
};

type RegistryInternals = {
  providerRequestConfigs: Map<string, unknown>;
  modelRequestHeaders: Map<string, unknown>;
};

function assemble(testCase: Case): unknown {
  const dir = mkdtempSync(join(tmpdir(), "modus-registry-persistence-"));
  const modelsPath = join(dir, "models.json");
  if (testCase.modelsJsonText !== null) writeFileSync(modelsPath, testCase.modelsJsonText);
  const savedEnv = process.env;
  process.env = { ...testCase.env };
  resetOAuthProviders();
  try {
    const authStorage = AuthStorage.inMemory(testCase.auth as never);
    const registry = ModelRegistry.create(authStorage, modelsPath);
    registry.registerProvider("antigravity", { name: "Antigravity", oauth: antigravityOAuth });
    const catalog = parseModelCatalog(testCase.catalog);
    const bundled = ModelRegistry.inMemory(authStorage).getAll();
    service.assertNoNativeProviderCollisionsFor(bundled, catalog);
    const configs = service.catalogProviderConfigsFor(
      bundled,
      authStorage.getOAuthProviders(),
      catalog,
      (provider) => testCase.localRows[provider],
      service.parseCustomModelsJsonText(testCase.modelsJsonText ?? undefined),
    );
    for (const [provider, config] of configs) registry.registerProvider(provider, config);
    for (const [provider, config] of service.nativeProviderRegistrations(
      testCase.antigravityHasProjectId ? "project" : null,
    )) {
      registry.registerProvider(
        provider,
        provider === "antigravity" ? { ...config, oauth: antigravityOAuth } : config,
      );
    }
    const models = registry.getAll();
    const internals = registry as unknown as RegistryInternals;
    const error = registry.getError()?.replaceAll(modelsPath, MODELS_JSON) ?? null;
    if (testCase.syntaxError) expect(error).toMatch(/^Failed to parse models\.json: /);
    return JSON.parse(
      JSON.stringify({
        loadError: testCase.syntaxError ? "<syntax error>" : error,
        providerOrder: [...new Set(models.map((model) => model.provider))],
        models: models.filter((model) => testCase.inspect.includes(model.provider)),
        availableProviders: [...new Set(registry.getAvailable().map((model) => model.provider))],
        authStatus: Object.fromEntries(
          testCase.statusProviders.map((provider) => [
            provider,
            registry.getProviderAuthStatus(provider),
          ]),
        ),
        displayNames: Object.fromEntries(
          testCase.statusProviders.map((provider) => [
            provider,
            registry.getProviderDisplayName(provider),
          ]),
        ),
        requestConfigs: Object.fromEntries(internals.providerRequestConfigs),
        modelHeaders: Object.fromEntries(internals.modelRequestHeaders),
      }),
    );
  } finally {
    process.env = savedEnv;
    resetOAuthProviders();
  }
}

describe("Rust model registry persistence parity", () => {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    oauthProviderIds: string[];
    cases: Case[];
  };

  it("runs without Vertex ADC credentials on this machine", () => {
    expect(
      existsSync(join(homedir(), ".config", "gcloud", "application_default_credentials.json")),
    ).toBe(false);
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
