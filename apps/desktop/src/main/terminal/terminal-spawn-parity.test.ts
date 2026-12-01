import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-spawn.json";
import { spawnHostCommand, terminalInfoForSpawn } from "./terminal-spawn";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("terminal spawn Rust parity", () => {
  it("projects terminal info and host spawn commands exactly like the fixtures", () => {
    for (const row of fixture.spawns as Row[]) {
      const agentEnv = Object.fromEntries(row.agentEnv as Array<[string, string]>);
      expect(terminalInfoForSpawn(row.id, row.input, row.startedAt), row.name).toEqual(
        row.expectedInfo,
      );
      const command = spawnHostCommand(row.id, row.input, row.fallbackCwd, agentEnv);
      expect(`${JSON.stringify(command)}\n`, row.name).toBe(row.expectedCommandLine);
    }
  });
});
