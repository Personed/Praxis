import { describe, expect, it } from "vitest";
import validationCases from "../../../../../crates/modus-mcp-core/tests/fixtures/mcp-ipc-validation-cases.json";
import { cwdSchema, mcpApproveSchema, mcpConfigFilesSchema, mcpUpsertSchema } from "./schemas";

// Shared with crates/modus-mcp-core/tests/mcp_ipc_validation_parity.rs.

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Row = Record<string, any>;
// biome-ignore lint/suspicious/noExplicitAny: the schemas intentionally have different output types.
type Schema = { safeParse: (input: unknown) => any };

function expandRepeat(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandRepeat);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (
      Object.keys(object).length === 2 &&
      object.$repeatArray !== undefined &&
      typeof object.count === "number"
    ) {
      return Array.from({ length: object.count }, () => expandRepeat(object.$repeatArray));
    }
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
  const result = schema.safeParse(expandRepeat(row.input));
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

describe("MCP IPC validation Rust parity", () => {
  it.each([
    ["cwd", cwdSchema],
    ["mcpApprove", mcpApproveSchema],
    ["mcpConfigFiles", mcpConfigFilesSchema],
    ["mcpUpsert", mcpUpsertSchema],
  ] as const)("%s", (group, schema) => {
    for (const row of validationCases[group] as Row[]) {
      expectParity(row, schema);
    }
  });
});
