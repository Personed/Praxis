import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-registry-state.json";
import type { TerminalInfo } from "../../shared/contracts";
import {
  appendTerminalOutput,
  findRunningUserTerminalRecord,
  terminalIdsToPrune,
} from "./terminal-registry-state";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("terminal registry state Rust parity", () => {
  it("appends capped output exactly like the fixtures", () => {
    for (const row of fixture.append as Row[]) {
      expect(appendTerminalOutput(row.output, row.data, row.maxBytes), row.name).toEqual(
        row.expected,
      );
    }
  });

  it("finds reusable user terminals exactly like the fixtures", () => {
    for (const row of fixture.userReuse as Row[]) {
      const records = (row.records as Row[]).map((info) => ({ info: info as TerminalInfo }));
      const actual = findRunningUserTerminalRecord(records, row.input.workspaceId, row.input.cwd);
      expect(actual?.info.id ?? null, row.name).toBe(row.expected);
    }
  });

  it("selects pruned exited terminals exactly like the fixtures", () => {
    for (const row of fixture.prune as Row[]) {
      const records = (row.records as Row[]).map((record) => ({
        exited: record.exited,
        info: {
          id: record.id,
          ...(record.endedAt !== undefined ? { endedAt: record.endedAt } : {}),
        },
      }));
      expect(terminalIdsToPrune(records, row.maxRetained), row.name).toEqual(row.expected);
    }
  });
});
