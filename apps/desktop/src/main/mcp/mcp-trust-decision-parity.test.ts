import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../../../crates/modus-mcp-core/tests/fixtures/mcp-trust-decision-cases.json";
import { type McpServerConfig, userMcpConfigPath } from "./mcp-config";

const db = vi.hoisted(() => ({ current: undefined as DatabaseSync | undefined }));

vi.mock("../db/database", () => ({
  getDatabase: () => {
    if (!db.current) throw new Error("Test database is not initialized.");
    return db.current;
  },
}));

import { getMcpConfigFingerprint, readMcpTrust, trustKey } from "./mcp-trust-store";

function replaceFingerprint(value: unknown, fingerprint: string): unknown {
  return JSON.parse(JSON.stringify(value).replaceAll("$FINGERPRINT", fingerprint));
}

beforeEach(() => {
  db.current?.close();
  db.current = new DatabaseSync(":memory:");
  db.current.exec(`create table app_settings (
    key text primary key, value text, updated_at text not null
  )`);
});

describe("MCP trust decision parity fixtures", () => {
  it("matches stored trust parsing and trust decisions", () => {
    const config = cases.config as McpServerConfig;
    const fingerprint = getMcpConfigFingerprint(config, cases.workspaceRoot);
    const key = trustKey(config, cases.workspaceRoot);
    for (const c of cases.projectCases) {
      db.current?.prepare("delete from app_settings").run();
      if (c.storedText !== null) {
        db.current
          ?.prepare("insert into app_settings (key, value, updated_at) values (?, ?, ?)")
          .run(
            key,
            c.storedText.replaceAll("$FINGERPRINT", fingerprint),
            "2026-01-01T00:00:00.000Z",
          );
      }
      const actual = readMcpTrust(config, cases.workspaceRoot);
      expect(actual, c.name).toEqual(replaceFingerprint(c.expectedDecision, fingerprint));
      expect(JSON.stringify(actual), `${c.name} key order`).toBe(
        JSON.stringify(replaceFingerprint(c.expectedDecision, fingerprint)),
      );
    }
  });

  it("matches user-owned global trust decisions", () => {
    for (const c of cases.userCases) {
      const config = {
        ...cases.userConfig,
        source: userMcpConfigPath(),
        readOnlyToolAllowlist: c.readOnlyToolAllowlist,
      } as McpServerConfig;
      const actual = readMcpTrust(config, cases.workspaceRoot);
      expect(actual, c.name).toEqual(c.expectedDecision);
      expect(JSON.stringify(actual), `${c.name} key order`).toBe(
        JSON.stringify(c.expectedDecision),
      );
    }
  });
});
