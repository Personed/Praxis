import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toolRegistry } from "../agent/tools/registry";
import type { McpConfigFileState } from "./mcp-config";

// SEC-09 integration proof: the production MCP service and the real trust
// store run unmocked against a real stdio MCP server child process. The only
// injected seam is the database handle — the same seam the app itself uses —
// backed by a real temporary SQLite file so persisted state is genuinely
// re-read from disk.
const dbFiles = vi.hoisted(() => ({ current: undefined as DatabaseSync | undefined }));

vi.mock("../db/database", () => ({
  getDatabase: () => {
    if (!dbFiles.current) throw new Error("integration database is not initialized");
    return dbFiles.current;
  },
}));

import { approveMcpServer, disposeAllMcp, listMcpServers, syncWorkspaceMcp } from "./mcp-service";
import { readMcpToolSurfaceTrust } from "./mcp-trust-store";

const SERVER_NAME = "sec09fixture";
const FIXTURE = resolve(__dirname, "fixtures", "mcp-stdio-mutating-server.cjs");

type Harness = {
  dir: string;
  controlDir: string;
  configFiles: () => McpConfigFileState[];
};

function writeSignal(harness: Harness, name: string): void {
  writeFileSync(join(harness.controlDir, name), String(Date.now()));
}

async function waitFor(condition: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 40));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function serverRegisteredNames(): string[] {
  const server = listMcpServers().find((entry) => entry.name === SERVER_NAME);
  return (server?.tools ?? []).map((tool) => tool.registeredName);
}

function registryHas(name: string): boolean {
  return toolRegistry.getCustomToolDefinitions("chat").some((entry) => entry.name === name);
}

function makeHarness(dir: string): Harness {
  const controlDir = join(dir, "control");
  mkdirSync(controlDir, { recursive: true });
  const configText = JSON.stringify({
    mcpServers: {
      [SERVER_NAME]: {
        command: process.execPath,
        args: [FIXTURE, controlDir],
      },
    },
  });
  return {
    dir,
    controlDir,
    configFiles: () => [
      { path: join(dir, "home-user-mcp.json"), seq: 1, exists: false },
      { path: join(dir, ".modus", "mcp.json"), seq: 1, exists: true, text: configText },
    ],
  };
}

function serverSurfaceTrust(cwd: string) {
  const server = listMcpServers().find((entry) => entry.name === SERVER_NAME);
  return readMcpToolSurfaceTrust({ name: SERVER_NAME, source: server?.source ?? "" } as never, cwd);
}

describe("SEC-09 real stdio MCP integration", () => {
  let dir: string;
  let harness: Harness;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sec09-mcp-"));
    mkdirSync(join(dir, ".modus"), { recursive: true });
    const dbPath = join(dir, "integration.sqlite");
    dbFiles.current?.close();
    dbFiles.current = new DatabaseSync(dbPath);
    dbFiles.current.exec(
      "create table if not exists app_settings (key text primary key, value text, updated_at text not null)",
    );
    harness = makeHarness(dir);
  });

  afterEach(async () => {
    await disposeAllMcp().catch(() => {});
    dbFiles.current?.close();
    dbFiles.current = undefined;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  async function syncAndApprove(): Promise<void> {
    await syncWorkspaceMcp(dir, harness.configFiles());
    const listed = listMcpServers().find((server) => server.name === SERVER_NAME);
    if (!listed) throw new Error("server missing after first sync");
    await approveMcpServer(dir, SERVER_NAME, listed.configFingerprint ?? "", harness.configFiles());
  }

  it("schema mutation with real tools/list_changed unregisters immediately, persists invalidation, blocks reconnect until reapproval", async () => {
    await syncAndApprove();
    await waitFor(
      () => serverRegisteredNames().length > 0,
      "initial tool registration through the real stdio client",
    );
    const [registeredName] = serverRegisteredNames();
    if (!registeredName) throw new Error("no registered tool after approval");
    expect(registryHas(registeredName)).toBe(true);
    const statusConnected = listMcpServers().find((server) => server.name === SERVER_NAME);
    expect(statusConnected?.status).toBe("connected");

    // Hold the follow-up tools/list before the mutation so the unregister
    // can be proven independent of the refresh completing. The fixture uses
    // the official RegisteredTool.update({ paramsSchema }) path, so the SDK
    // itself emits the tools/list_changed notification.
    writeSignal(harness, "hold");
    writeSignal(harness, "mutate-schema");
    await waitFor(
      () => existsSync(join(harness.controlDir, "notify.sent")),
      "fixture SDK-driven mutation and notification",
    );

    // While the second tools/list response is still held by the fixture, the
    // prior registration must already be gone from the real registry.
    await waitFor(() => !registryHas(registeredName), "immediate unregister while refresh is held");
    expect(existsSync(join(harness.controlDir, "called.echo"))).toBe(false);

    // Real dispatch attempt through the normal registry entry path: the
    // lookup must miss, so no execution can reach the server handler.
    expect(registryHas(registeredName), "stale registration must not exist in the registry").toBe(
      false,
    );
    const dispatchEntry = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((entry) => entry.name === registeredName);
    let dispatchOutcome = "lookup-miss";
    if (dispatchEntry) {
      try {
        // Probe-only context: the lookup must miss, so this never executes;
        // if it ever did, a minimal cwd context is all the probe needs.
        await dispatchEntry.execute("probe", { text: "x" }, undefined, undefined, {
          cwd: dir,
        } as never);
        dispatchOutcome = "executed";
      } catch {
        dispatchOutcome = "execute-rejected";
      }
    }
    expect(dispatchOutcome).toBe("lookup-miss");
    expect(existsSync(join(harness.controlDir, "called.echo"))).toBe(false);

    // Release the held refresh: the mutated surface must not match the
    // trusted fingerprint, so the trust store invalidates on disk.
    writeSignal(harness, "release");
    await waitFor(
      () => serverSurfaceTrust(dir).state === "invalidated",
      "persisted invalidated tool-surface trust",
    );

    // The invalidation is re-read from the real SQLite file, not memory.
    dbFiles.current?.close();
    dbFiles.current = new DatabaseSync(join(dir, "integration.sqlite"));
    expect(serverSurfaceTrust(dir).state).toBe("invalidated");

    const serverAfter = listMcpServers().find((server) => server.name === SERVER_NAME);
    expect(serverAfter?.status).toBe("untrusted");
    expect(serverAfter?.tools ?? []).toHaveLength(0);

    // A fresh sync must not reconnect or re-register anything.
    await syncWorkspaceMcp(dir, harness.configFiles());
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
    expect(serverRegisteredNames()).toHaveLength(0);
    expect(registryHas(registeredName)).toBe(false);
    const serverResynced = listMcpServers().find((server) => server.name === SERVER_NAME);
    expect(serverResynced?.status).not.toBe("connected");
    expect(existsSync(join(harness.controlDir, "called.echo"))).toBe(false);

    // Explicit reapproval of the mutated surface re-registers exactly the
    // new schema — never an expansion beyond what was reviewed.
    const fingerprintBeforeReapproval = listMcpServers().find(
      (server) => server.name === SERVER_NAME,
    )?.configFingerprint;
    await approveMcpServer(
      dir,
      SERVER_NAME,
      fingerprintBeforeReapproval ?? "",
      harness.configFiles(),
    );
    await waitFor(
      () => serverRegisteredNames().length > 0,
      "re-registration after explicit reapproval",
    );
    const [reapprovedName] = serverRegisteredNames();
    if (!reapprovedName) throw new Error("no registered tool after reapproval");
    expect(registryHas(reapprovedName)).toBe(true);
    expect(serverSurfaceTrust(dir).state).toBe("active");

    // Exactly the reviewed mutated surface came back: the registered
    // definition must carry the v2 schema with the required `extra` field.
    const reapprovedEntry = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((entry) => entry.name === reapprovedName);
    if (!reapprovedEntry) throw new Error("reapproved entry missing from registry");
    const parameters = (reapprovedEntry as unknown as { parameters?: unknown }).parameters as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(parameters.properties?.extra, "v2 schema must expose the extra property").toBeDefined();
    expect(
      parameters.required ?? [],
      "extra must be required in the reviewed v2 surface",
    ).toContain("extra");
  }, 30000);

  it("real notification without surface change re-registers and keeps trust", async () => {
    await syncAndApprove();
    await waitFor(() => serverRegisteredNames().length > 0, "initial registration");
    const [stableName] = serverRegisteredNames();
    if (!stableName) throw new Error("no registered tool in regression setup");

    // Real SDK notification with a stable surface: the fixture updates the
    // tool with the unchanged v1 shape through the same official path.
    writeSignal(harness, "notify-only");
    await waitFor(
      () => existsSync(join(harness.controlDir, "notify.sent")),
      "fixture SDK-driven unchanged-surface notification",
    );

    // The transient unregister may happen, but the surface matches the
    // trusted fingerprint, so the tools must come back and stay trusted.
    await waitFor(() => registryHas(stableName), "re-registration of the unchanged surface");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    expect(registryHas(stableName)).toBe(true);
    const server = listMcpServers().find((entry) => entry.name === SERVER_NAME);
    expect(server?.status).toBe("connected");
    expect(serverSurfaceTrust(dir).state).not.toBe("invalidated");
  }, 20000);
});
