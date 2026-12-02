import { describe, expect, it } from "vitest";
import validationCases from "../../../../../crates/modus-model-registry/tests/fixtures/provider-ipc-validation-cases.json";
import {
  configureProviderSchema,
  limitsCodexEnabledSchema,
  limitsNoInputSchema,
  providerAuthOperationSchema,
  providerAuthResponseSchema,
  providerAuthStartSchema,
  sessionIdSchema,
  setProviderModelsEnabledSchema,
  testCustomProviderSchema,
  updateModelConfigSchema,
  upsertCustomProviderSchema,
} from "./schemas";

// Shared with crates/modus-model-registry/tests/provider_ipc_validation_parity.rs.

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Row = Record<string, any>;
// biome-ignore lint/suspicious/noExplicitAny: the four schemas have different output types.
type Schema = { safeParse: (input: unknown) => any };

function expandRepeat(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandRepeat);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (
      Object.keys(object).length === 2 &&
      typeof object.$repeat === "string" &&
      typeof object.count === "number"
    ) {
      return object.$repeat.repeat(object.count);
    }
    return Object.fromEntries(
      Object.entries(object).map(([key, item]) => [key, expandRepeat(item)]),
    );
  }
  return value;
}

function expectParity(row: Row, schema: Schema) {
  const input = expandRepeat(row.input);
  const result = schema.safeParse(input);
  if (row.output !== undefined) {
    expect(result.success, row.name).toBe(true);
    expect(result.data, row.name).toEqual(row.output);
    expect(JSON.stringify(result.data), `${row.name} key order`).toBe(JSON.stringify(row.output));
  } else if (row.errors) {
    expect(result.success, row.name).toBe(false);
    expect(
      result.error.issues.map((issue: { message: string }) => issue.message),
      row.name,
    ).toEqual(row.errors);
  } else {
    expect(result.success, row.name).toBe(row.ok);
  }
}

describe("model/provider IPC validation Rust parity", () => {
  it.each([
    ["providerAuthStart", providerAuthStartSchema],
    ["providerAuthOperation", providerAuthOperationSchema],
    ["providerAuthResponse", providerAuthResponseSchema],
    ["limitsCodexEnabled", limitsCodexEnabledSchema],
    ["setProviderModelsEnabled", setProviderModelsEnabledSchema],
    ["configureProvider", configureProviderSchema],
    ["updateModelConfig", updateModelConfigSchema],
    ["upsertCustomProvider", upsertCustomProviderSchema],
    ["testCustomProvider", testCustomProviderSchema],
    ["modelProviderId", sessionIdSchema],
    ["limitsNoInput", limitsNoInputSchema],
  ] as const)("%s", (group, schema) => {
    for (const row of validationCases[group] as Row[]) {
      expectParity(row, schema);
    }
  });
});
