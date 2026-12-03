import path from "node:path";
import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-mcp-core/tests/fixtures/mcp-pure-cases.json";
import {
  defaultMcpConfigPath,
  findServerMap,
  interpolateEnv,
  loadMcpConfigFiles,
  mcpConfigPaths,
  parseMcpConfig,
  userMcpConfigPath,
} from "./mcp-config";
import {
  mcpToolName,
  mcpToolStaticProjection,
  toAgentContent,
  toParametersSchema,
  truncateUtf8,
} from "./mcp-service";
import {
  canonicalConfig,
  getMcpConfigFingerprint,
  isUserOwnedGlobalConfigFor,
  trustKey,
  validateAllowlist,
} from "./mcp-trust-store";

function expectJson(actual: unknown, expected: unknown, label: string): void {
  expect(actual, label).toEqual(expected);
  expect(JSON.stringify(actual), `${label} key order`).toBe(JSON.stringify(expected));
}

describe("MCP Rust parity fixtures", () => {
  it("matches pure MCP config/trust/service behavior", () => {
    for (const c of cases.interpolate) {
      expect(interpolateEnv(c.input, c.env as never)).toBe(c.output);
    }
    for (const c of cases.serverMapDetection) {
      expectJson(findServerMap(c.input) ?? null, c.output, "server map");
    }
    for (const c of cases.parseCases) {
      expectJson(
        parseMcpConfig(JSON.stringify(c.input), c.source, c.env as never),
        c.output,
        c.name,
      );
    }
    for (const c of cases.pathJoin) {
      expect(path[c.platform as "posix" | "win32"].join(...c.parts)).toBe(c.output);
    }
  });

  it("matches Node path resolve behavior", () => {
    const originalCwd = process.cwd;
    try {
      for (const c of cases.pathResolve) {
        if (c.oracle !== "node-native") continue;
        process.cwd = () => c.cwd;
        expect(path[c.platform as "posix" | "win32"].resolve(...c.parts), c.name).toBe(c.output);
      }
    } finally {
      process.cwd = originalCwd;
    }
  });

  it("matches remaining pure MCP config/trust/service behavior", () => {
    if (process.platform !== "win32") {
      for (const c of cases.paths) {
        expect(userMcpConfigPath(c.home)).toBe(c.user);
        expect(mcpConfigPaths(c.cwd, c.home)).toEqual(c.paths);
        expect(defaultMcpConfigPath(c.cwd)).toBe(c.default);
      }
    }
    for (const c of cases.loadFiles) {
      expectJson(
        loadMcpConfigFiles(c.files as never, { env: c.env as never }),
        c.output,
        "load files",
      );
    }
    const originalCwd = process.cwd;
    try {
      for (const c of cases.trust) {
        if (new Intl.Collator().resolvedOptions().locale !== c.host.locale) continue;
        process.cwd = () => c.host.cwd;
        const resolvePath = (input: string) =>
          path[c.host.platform as "posix" | "win32"].resolve(input);
        const canonical = canonicalConfig(c.config as never, c.workspaceRoot, resolvePath);
        expectJson(canonical, c.canonical, `${c.name} canonical`);
        expect(JSON.stringify(canonical), `${c.name} canonical bytes`).toBe(c.canonicalJson);
        expect(
          getMcpConfigFingerprint(c.config as never, c.workspaceRoot, resolvePath),
          c.name,
        ).toBe(c.fingerprint);
        expect(trustKey(c.config as never, c.workspaceRoot, resolvePath), c.name).toBe(c.trustKey);
      }
    } finally {
      process.cwd = originalCwd;
    }
    for (const c of cases.validateStoredAllowlist) {
      expect(validateAllowlist(c.input) ?? null).toEqual(c.output);
    }
    for (const c of cases.userOwned) {
      expect(isUserOwnedGlobalConfigFor(c.source, c.userPath)).toBe(c.output);
    }
    for (const c of cases.toolNames) {
      expect(mcpToolName(c.server, c.tool, c.mode as never, c.configIdentity as never)).toBe(
        c.output,
      );
    }
    for (const c of cases.truncate) expect(truncateUtf8(c.input, c.maxBytes)).toBe(c.output);
    for (const c of cases.parametersSchema) {
      expectJson(toParametersSchema(c.input), c.output, "schema");
    }
    for (const c of cases.staticProjection) {
      expectJson(
        mcpToolStaticProjection(
          c.input.serverName,
          {
            name: c.input.toolName,
            description: c.input.description,
            inputSchema: c.input.inputSchema,
          },
          c.input.readOnlyAllowlisted,
          ("configIdentity" in c.input ? c.input.configIdentity : undefined) as never,
        ),
        c.output,
        "static projection",
      );
    }
    for (const c of cases.agentContent) {
      expectJson(toAgentContent(c.items, c.appended as never), c.output, "agent content");
    }
  });
});
