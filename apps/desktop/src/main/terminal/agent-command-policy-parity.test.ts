import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/command-policy.json";
import {
  agentCommandEnv,
  controlledAgentCommandForPlatform,
  defaultShellFor,
  parseControlledNpmCheck,
} from "./agent-command-policy";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("agent command policy Rust parity", () => {
  it("parses controlled npm checks exactly like the fixtures", () => {
    for (const row of fixture.parseControlledNpmCheck as Row[]) {
      expect(parseControlledNpmCheck(row.command), row.name).toEqual(row.expected ?? undefined);
    }
  });

  it("rewrites controlled commands exactly like the fixtures", () => {
    for (const row of fixture.controlledAgentCommand as Row[]) {
      expect(
        controlledAgentCommandForPlatform(row.command, row.cwd, row.platform, row.processCwd),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("builds agent command environments in exact key order", () => {
    for (const row of fixture.agentCommandEnv as Row[]) {
      expect(Object.entries(agentCommandEnv(row.platform))).toEqual(row.expected);
    }
  });

  it("resolves default shells exactly like the fixtures", () => {
    for (const row of fixture.defaultShell as Row[]) {
      expect(
        defaultShellFor(
          row.platform,
          row.modusDefaultShell ?? undefined,
          row.shellEnv ?? undefined,
          (exe) => row.path[exe],
        ),
        row.name,
      ).toBe(row.expected);
    }
  });
});
