import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import catalogCases from "../../../../../crates/modus-model-registry/tests/fixtures/catalog-cases.json";
import modelDefaultsCases from "../../../../../crates/modus-model-registry/tests/fixtures/model-defaults-cases.json";
import modelInfoCases from "../../../../../crates/modus-model-registry/tests/fixtures/model-info-cases.json";
import helperCases from "../../../../../crates/modus-model-registry/tests/fixtures/pure-helpers.json";
import thinkingCases from "../../../../../crates/modus-model-registry/tests/fixtures/thinking-state-cases.json";
import {
  catalogIsFreshAt,
  catalogRetryDelayMs,
  catalogStatusRetryable,
  parseModelCatalog,
} from "./model-catalog-service";
import { parseCodexRateLimits, parseDeepSeek, parseOpenRouter } from "./provider-limits-service";
import { mergeNativeProviderMetadata } from "./providers/native-provider-manifest";

// Shared with crates/modus-model-registry/tests/parity.rs so the Rust port and the
// TypeScript implementation are held to the same expectations.

let userData = "";
let service: typeof import("./model-service");

vi.mock("electron", () => ({ app: { getPath: () => userData } }));

beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), "modus-model-registry-parity-"));
  service = await import("./model-service");
});

afterAll(async () => {
  await rm(userData, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Case = Record<string, any>;
const cases = (group: keyof typeof helperCases): Case[] => helperCases[group] as Case[];
const orNull = (value: unknown) => (value === undefined ? null : value);

describe("model registry Rust parity fixtures", () => {
  it("custom provider helpers", () => {
    for (const c of cases("sanitizeProviderId")) {
      if (c.error) expect(() => service.sanitizeProviderId(c.input)).toThrow(c.error);
      else expect(service.sanitizeProviderId(c.input)).toBe(c.output);
    }
    for (const c of cases("sanitizeHeaders")) {
      expect(orNull(service.sanitizeHeaders(c.input))).toEqual(c.output);
    }
    for (const c of cases("applyClientHeaderOverrides")) {
      const actual = orNull(service.applyClientHeaderOverrides(c.api, c.headers));
      expect(actual).toEqual(c.output);
      expect(Object.keys(actual ?? {})).toEqual(Object.keys(c.output ?? {}));
    }
    for (const c of cases("normalizeThinkingLevelMap")) {
      expect(JSON.stringify(orNull(service.normalizeThinkingLevelMap(c.input)))).toBe(
        JSON.stringify(c.output),
      );
    }
    for (const c of cases("normalizeModelInputKinds")) {
      expect(service.normalizeModelInputKinds(c.input)).toEqual(c.output);
    }
    for (const c of cases("normalizeCost")) {
      expect(service.normalizeCost(c.input)).toEqual(c.output);
    }
  });

  it("ordering helpers", () => {
    for (const c of cases("providerSortIndex")) {
      expect(service.providerSortIndex(c.input)).toBe(c.output);
    }
    for (const c of cases("isModelEnabled")) {
      const config = c.enabled === undefined ? undefined : { enabled: c.enabled };
      expect(service.isModelEnabled(c.provider, config)).toBe(c.output);
    }
  });

  it("model id helpers", () => {
    for (const c of cases("modelToId")) {
      expect(
        service.modelToId({ provider: c.provider, id: c.id } as Parameters<
          typeof service.modelToId
        >[0]),
      ).toBe(c.output);
    }
    for (const c of cases("splitModelId")) {
      expect(JSON.stringify(orNull(service.splitModelId(c.input)))).toBe(JSON.stringify(c.output));
    }
  });

  it("thinking state projection", () => {
    for (const c of thinkingCases.cases) {
      const actual = JSON.parse(
        JSON.stringify(service.thinkingStateForModelInput(c.input as never)),
      );
      expect(actual, c.name).toEqual(c.output);
      expect(JSON.stringify(actual), `${c.name} key order`).toBe(JSON.stringify(c.output));
    }
  });

  it("model default usability helpers", async () => {
    const { getDatabase } = await import("../db/database");
    for (const c of modelDefaultsCases.defaultModelId) {
      getDatabase()
        .prepare(
          `insert into app_settings (key, value, updated_at)
           values ('model.default', ?, ?)
           on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(c.configured, new Date().toISOString());
      expect(orNull(service.getDefaultModelId(c.models as never)), c.name).toEqual(c.output);
    }
    getDatabase().prepare("update app_settings set value = null where key = 'model.default'").run();
    for (const c of modelDefaultsCases.isUsableModelId) {
      expect(service.isUsableModelId(c.modelId, c.models as never), c.name).toBe(c.output);
    }
  });

  it("model info projection", () => {
    for (const c of modelInfoCases.cases as Case[]) {
      const input = c.input;
      const actual = JSON.parse(
        JSON.stringify(
          service.modelToInfo(
            input.model as never,
            input.available,
            input.config as never,
            input.providerRow as never,
          ),
        ),
      );
      expect(actual, c.name).toEqual(c.output);
      expect(JSON.stringify(actual), `${c.name} key order`).toBe(JSON.stringify(c.output));
    }
  });

  it("native provider metadata merge", () => {
    for (const c of cases("mergeNativeProviderMetadata")) {
      if (c.error) {
        expect(() => mergeNativeProviderMetadata(c.base, c.manifest)).toThrow(c.error);
      } else {
        expect(JSON.stringify(mergeNativeProviderMetadata(c.base, c.manifest))).toBe(
          JSON.stringify(c.output),
        );
      }
    }
  });

  it("provider limit parsers", () => {
    for (const c of cases("parseOpenRouter")) {
      expect(JSON.stringify(orNull(parseOpenRouter(c.input)))).toBe(JSON.stringify(c.output));
    }
    for (const c of cases("parseDeepSeek")) {
      expect(JSON.stringify(orNull(parseDeepSeek(c.input)))).toBe(JSON.stringify(c.output));
    }
    for (const c of cases("parseCodexRateLimits")) {
      expect(JSON.stringify(orNull(parseCodexRateLimits(c.input)))).toBe(JSON.stringify(c.output));
    }
  });

  it("catalog validation", () => {
    for (const c of catalogCases.cases as Case[]) {
      if (c.valid) expect(() => parseModelCatalog(c.document), c.name).not.toThrow();
      else expect(() => parseModelCatalog(c.document), c.name).toThrow();
    }
    for (const [value, ms] of catalogCases.generatedAtMs as Array<[string, number]>) {
      expect(Date.parse(value)).toBe(ms);
    }
    for (const c of catalogCases.refreshDecisions.fresh as Case[]) {
      expect(catalogIsFreshAt(c.mtimeMs, c.nowMs)).toBe(c.expected);
    }
    for (const c of catalogCases.refreshDecisions.retryable as Case[]) {
      expect(catalogStatusRetryable(c.status)).toBe(c.expected);
    }
    for (const c of catalogCases.refreshDecisions.retryDelayMs as Case[]) {
      expect(catalogRetryDelayMs(c.attempt)).toBe(c.expected);
    }
  });
});
