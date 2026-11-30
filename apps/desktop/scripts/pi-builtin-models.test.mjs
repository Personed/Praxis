import { readFileSync } from "node:fs";
import { findEnvKeys } from "@earendil-works/pi-ai/compat";
import { getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vitest";
import { buildPiBuiltinModels } from "../../../scripts/generate-pi-builtin-models.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

describe("pi builtin model snapshot for the Rust model registry", () => {
  it("matches the installed pi packages (run scripts/generate-pi-builtin-models.mjs)", async () => {
    const committed = read("../../../crates/modus-model-registry/data/pi-builtin-models.json");
    expect(committed).toStrictEqual(await buildPiBuiltinModels());
  });

  it("keeps the Rust env API key table in sync with pi-ai", () => {
    const table = read("../../../crates/modus-model-registry/tests/fixtures/env-api-key-vars.json");
    const env = Object.fromEntries(
      Object.values(table)
        .flat()
        .map((name) => [name, "set"]),
    );
    for (const provider of new Set([...getBuiltinProviders(), ...Object.keys(table)])) {
      expect(findEnvKeys(provider, env) ?? null, provider).toStrictEqual(table[provider] ?? null);
    }
  });
});
