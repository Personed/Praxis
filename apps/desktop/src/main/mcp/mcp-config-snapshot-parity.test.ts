import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import validationCases from "../../../../../crates/modus-mcp-core/tests/fixtures/mcp-config-snapshot-cases.json";

// Shared with crates/modus-mcp-core/tests/mcp_config_snapshot_parity.rs.

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Row = Record<string, any>;

function normalizeHome(value: unknown): unknown {
  const home = homedir();
  if (typeof value === "string") return value.replaceAll(home, "$HOME");
  if (Array.isArray(value)) return value.map(normalizeHome);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        normalizeHome(item),
      ]),
    );
  }
  return value;
}

function expectJson(actual: unknown, expected: unknown, label: string): void {
  const normalized = normalizeHome(actual);
  expect(normalized, label).toEqual(expected);
  expect(JSON.stringify(normalized), `${label} key order`).toBe(JSON.stringify(expected));
}

describe("MCP config snapshot reducer Rust parity", () => {
  for (const row of validationCases.cases as Row[]) {
    const rowPlatform = row.platform === "win32" ? "win32" : "posix";
    const currentPlatform = process.platform === "win32" ? "win32" : "posix";
    (rowPlatform === currentPlatform ? it : it.skip)(row.name, async () => {
      vi.resetModules();
      const service = await import("./mcp-service");
      const config = await import("./mcp-config");
      for (const step of row.steps as Row[]) {
        const accepted = service.acceptMcpConfigFiles(row.cwd, step.input, row.home);
        expectJson(accepted, step.accepted, `${row.name} accepted`);
        const servers = config
          .loadMcpConfigFiles(accepted)
          .servers.map((server) =>
            server.transport === "stdio" && server.cwd === undefined
              ? { ...server, cwd: row.cwd }
              : server,
          );
        expectJson(servers, step.servers, `${row.name} servers`);
      }
    });
  }
});
