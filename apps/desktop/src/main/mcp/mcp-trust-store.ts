import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { getDatabase } from "../db/database";
import { type McpServerConfig, userMcpConfigPath } from "./mcp-config";

const MCP_TRUST_KEY_PREFIX = "mcp.trust:v1:";
const MCP_TOOL_SURFACE_KEY_PREFIX = "mcp.tool-surface:v1:";
const MAX_READ_ONLY_TOOL_ALLOWLIST = 100;
const MAX_TOOL_NAME_LENGTH = 256;

export type McpTrustState = {
  trusted: boolean;
  readOnlyToolAllowlist: string[];
};

export type McpToolSurfaceTrustState =
  | { state: "missing" }
  | { state: "malformed" }
  | {
      state: "active" | "invalidated";
      configFingerprint: string;
      toolSurfaceFingerprint: string;
    };

type StoredMcpTrust = {
  version: 1;
  fingerprint: string;
  readOnlyToolAllowlist: string[];
};

export function sortedRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

export function canonicalConfig(
  config: McpServerConfig,
  workspaceRoot: string,
  resolvePath: (...parts: string[]) => string = resolve,
): unknown {
  const common = {
    version: 1,
    workspaceRoot: resolvePath(workspaceRoot),
    source: resolvePath(config.source),
    name: config.name,
    enabled: config.enabled,
    transport: config.transport,
    requestedReadOnlyToolAllowlist: [...config.readOnlyToolAllowlist].sort(),
  };

  if (config.transport === "stdio") {
    return {
      ...common,
      command: config.command,
      args: config.args,
      env: sortedRecord(config.env),
      cwd: config.cwd === undefined ? undefined : resolvePath(config.cwd),
    };
  }

  return {
    ...common,
    url: config.url,
    headers: sortedRecord(config.headers),
  };
}

/** Fingerprint the effective host-resolved config without exposing its secrets. */
export function getMcpConfigFingerprint(
  config: McpServerConfig,
  workspaceRoot: string,
  resolvePath: (...parts: string[]) => string = resolve,
): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalConfig(config, workspaceRoot, resolvePath)))
    .digest("hex");
}

export function trustKey(
  config: McpServerConfig,
  workspaceRoot: string,
  resolvePath: (...parts: string[]) => string = resolve,
): string {
  const identity = [resolvePath(workspaceRoot), resolvePath(config.source), config.name].join("\0");
  return `${MCP_TRUST_KEY_PREFIX}${createHash("sha256").update(identity).digest("hex")}`;
}

function toolSurfaceKey(
  config: McpServerConfig,
  workspaceRoot: string,
  resolvePath: (...parts: string[]) => string = resolve,
): string {
  const identity = [resolvePath(workspaceRoot), resolvePath(config.source), config.name].join("\0");
  return `${MCP_TOOL_SURFACE_KEY_PREFIX}${createHash("sha256").update(identity).digest("hex")}`;
}

export function validateAllowlist(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_READ_ONLY_TOOL_ALLOWLIST) return undefined;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (
      typeof item !== "string" ||
      !item.trim() ||
      item.length > MAX_TOOL_NAME_LENGTH ||
      seen.has(item)
    ) {
      return undefined;
    }
    seen.add(item);
    names.push(item);
  }
  return names;
}

type StoredMcpToolSurface = {
  version: 1;
  configFingerprint: string;
  toolSurfaceFingerprint: string;
  status: "active" | "invalidated";
};

function readStoredValue(key: string): string | undefined {
  const row = getDatabase().prepare("select value from app_settings where key = ?").get(key) as
    | { value: string | null }
    | undefined;
  return typeof row?.value === "string" ? row.value : undefined;
}

function writeStoredValue(key: string, value: unknown): void {
  getDatabase()
    .prepare(
      `insert into app_settings (key, value, updated_at)
       values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), new Date().toISOString());
}

function readStoredToolSurface(key: string): StoredMcpToolSurface | "malformed" | "missing" {
  const value = readStoredValue(key);
  if (value === undefined) return "missing";
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "malformed";
    const record = parsed as Record<string, unknown>;
    if (
      record.version !== 1 ||
      typeof record.configFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.configFingerprint) ||
      typeof record.toolSurfaceFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.toolSurfaceFingerprint) ||
      (record.status !== "active" && record.status !== "invalidated")
    ) {
      return "malformed";
    }
    return {
      version: 1,
      configFingerprint: record.configFingerprint,
      toolSurfaceFingerprint: record.toolSurfaceFingerprint,
      status: record.status,
    };
  } catch {
    return "malformed";
  }
}

/**
 * Read the persisted server/tool surface binding for a config identity.
 * Malformed security state is explicit so callers can fail closed instead of
 * treating missing or corrupt data as a fresh approval.
 */
export function readMcpToolSurfaceTrust(
  config: McpServerConfig,
  workspaceRoot: string,
): McpToolSurfaceTrustState {
  const stored = readStoredToolSurface(toolSurfaceKey(config, workspaceRoot));
  if (stored === "missing" || stored === "malformed") return { state: stored };
  return {
    state: stored.status,
    configFingerprint: stored.configFingerprint,
    toolSurfaceFingerprint: stored.toolSurfaceFingerprint,
  };
}

export function writeMcpToolSurfaceTrust(
  config: McpServerConfig,
  workspaceRoot: string,
  toolSurfaceFingerprint: string,
  status: "active" | "invalidated" = "active",
): void {
  writeStoredValue(toolSurfaceKey(config, workspaceRoot), {
    version: 1,
    configFingerprint: getMcpConfigFingerprint(config, workspaceRoot),
    toolSurfaceFingerprint,
    status,
  } satisfies StoredMcpToolSurface);
}

function readStoredTrust(key: string): StoredMcpTrust | undefined {
  const value = readStoredValue(key);
  if (value === undefined) return undefined;

  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    const allowlist = validateAllowlist(record.readOnlyToolAllowlist);
    if (
      record.version !== 1 ||
      typeof record.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.fingerprint) ||
      allowlist === undefined
    ) {
      return undefined;
    }
    return { version: 1, fingerprint: record.fingerprint, readOnlyToolAllowlist: allowlist };
  } catch {
    return undefined;
  }
}

export function isUserOwnedGlobalConfigFor(configSource: string, userConfigPath: string): boolean {
  return resolve(configSource) === resolve(userConfigPath);
}

/** User-owned global settings keep their existing host-controlled policy. */
function isUserOwnedGlobalConfig(config: McpServerConfig): boolean {
  return isUserOwnedGlobalConfigFor(config.source, userMcpConfigPath());
}

export function readMcpTrust(config: McpServerConfig, workspaceRoot: string): McpTrustState {
  const surface = readMcpToolSurfaceTrust(config, workspaceRoot);
  const invalidatedForCurrentConfig = (): boolean => {
    if (surface.state !== "invalidated") return false;
    return surface.configFingerprint === getMcpConfigFingerprint(config, workspaceRoot);
  };
  const surfaceBlocksTrust = surface.state === "malformed" || invalidatedForCurrentConfig();

  if (isUserOwnedGlobalConfig(config)) {
    return {
      trusted: !surfaceBlocksTrust,
      readOnlyToolAllowlist: surfaceBlocksTrust
        ? []
        : (validateAllowlist(config.readOnlyToolAllowlist) ?? []),
    };
  }

  const configFingerprint = getMcpConfigFingerprint(config, workspaceRoot);
  const stored = readStoredTrust(trustKey(config, workspaceRoot));
  if (surfaceBlocksTrust || !stored || stored.fingerprint !== configFingerprint) {
    return { trusted: false, readOnlyToolAllowlist: [] };
  }
  return { trusted: true, readOnlyToolAllowlist: stored.readOnlyToolAllowlist };
}

/** Store a host decision only when the reviewed fingerprint is still current. */
export function approveMcpTrust(
  config: McpServerConfig,
  workspaceRoot: string,
  expectedFingerprint: string,
  readOnlyToolAllowlist: string[],
): void {
  const fingerprint = getMcpConfigFingerprint(config, workspaceRoot);
  if (expectedFingerprint !== fingerprint) {
    throw new Error("MCP server configuration changed; review it again before connecting.");
  }
  const allowlist = validateAllowlist(readOnlyToolAllowlist);
  if (allowlist === undefined) throw new Error("Invalid MCP read-only tool allowlist.");

  getDatabase()
    .prepare("delete from app_settings where key = ?")
    .run(toolSurfaceKey(config, workspaceRoot));

  getDatabase()
    .prepare(
      `insert into app_settings (key, value, updated_at)
       values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(
      trustKey(config, workspaceRoot),
      JSON.stringify({
        version: 1,
        fingerprint,
        readOnlyToolAllowlist: allowlist,
      } satisfies StoredMcpTrust),
      new Date().toISOString(),
    );
}

export function revokeMcpTrust(config: McpServerConfig, workspaceRoot: string): void {
  getDatabase()
    .prepare("delete from app_settings where key = ?")
    .run(trustKey(config, workspaceRoot));
}
