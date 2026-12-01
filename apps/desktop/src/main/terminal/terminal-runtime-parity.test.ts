import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-runtime.json";
import type { TerminalInfo } from "../../shared/contracts";
import { removeTerminalRecord, resizeTerminalRecord } from "./terminal-actions";
import { TerminalGrid } from "./terminal-grid";
import { applyTerminalHostEvent, applyTerminalHostExit } from "./terminal-host-events";
import { terminalReadFor } from "./terminal-read";
import { insertTerminalRecord } from "./terminal-registry-state";

// Shared with crates/modus-terminal-core/tests/runtime_parity.rs. This harness
// composes the same extracted TypeScript primitives as terminal-service.ts:
// registry/output effects first, grid write before renderer events, and a
// rendered snapshot before removal.

type RuntimeRecord = {
  info: TerminalInfo;
  grid: TerminalGrid;
  output: { text: string; produced: number };
  exited: boolean;
};

type Scenario = {
  name: string;
  terminal: TerminalInfo;
  ops: Array<
    | { type: "data"; data: string }
    | { type: "error"; message: string }
    | { type: "resize"; cols: number; rows: number }
    | { type: "exit"; exitCode?: number; endedAt: string }
    | { type: "hostExit"; endedAt: string }
    | { type: "remove" }
  >;
  expected: {
    ids: string[];
    records: Array<{
      id: string;
      render: string;
      rawOutput: string;
      produced: number;
      readOutput: string;
      exited: boolean;
      cols: number;
      rows: number;
    }>;
    removal?: { wasRunning: boolean; rendered: string };
  };
};

function createRuntime(info: TerminalInfo): Map<string, RuntimeRecord> {
  const records = new Map<string, RuntimeRecord>();
  insertTerminalRecord(records, {
    info,
    grid: new TerminalGrid(info.cols, info.rows),
    output: { text: "", produced: 0 },
    exited: false,
  });
  return records;
}

async function applyData(
  records: Map<string, RuntimeRecord>,
  id: string,
  data: string,
): Promise<void> {
  const effects = applyTerminalHostEvent(records, { type: "data", id, data }, "unused");
  for (const terminalId of effects.dataChanged) {
    const record = records.get(terminalId);
    record?.grid.write(data);
    await record?.grid.flush();
  }
}

async function applyError(
  records: Map<string, RuntimeRecord>,
  id: string,
  message: string,
): Promise<void> {
  const data = `\r\n[pty-host error] ${message}\r\n`;
  const effects = applyTerminalHostEvent(records, { type: "error", id, message }, "unused");
  for (const terminalId of effects.dataChanged) {
    const record = records.get(terminalId);
    record?.grid.write(data);
    await record?.grid.flush();
  }
}

describe("terminal runtime state Rust parity", () => {
  for (const scenario of fixture.scenarios as Scenario[]) {
    it(`composes ${scenario.name} exactly like the fixture`, async () => {
      const records = createRuntime(structuredClone(scenario.terminal));
      const id = scenario.terminal.id;
      let removal: { wasRunning: boolean; rendered: string } | undefined;
      try {
        for (const op of scenario.ops) {
          if (op.type === "data") {
            await applyData(records, id, op.data);
          } else if (op.type === "error") {
            await applyError(records, id, op.message);
          } else if (op.type === "resize") {
            const record = records.get(id);
            if (resizeTerminalRecord(record, op.cols, op.rows)) {
              record?.grid.resize(op.cols, op.rows);
              await record?.grid.flush();
            }
          } else if (op.type === "exit") {
            applyTerminalHostEvent(
              records,
              {
                type: "exit",
                id,
                ...(op.exitCode !== undefined ? { exit_code: op.exitCode } : {}),
              },
              op.endedAt,
            );
          } else if (op.type === "hostExit") {
            applyTerminalHostExit(records, op.endedAt);
          } else {
            const record = records.get(id);
            if (record) {
              await record.grid.flush();
              const rendered = record.grid.render();
              const removed = removeTerminalRecord(records, id);
              removal = { wasRunning: removed?.wasRunning ?? false, rendered };
              record.grid.dispose();
            }
          }
        }

        expect([...records.keys()]).toEqual(scenario.expected.ids);
        for (const expected of scenario.expected.records) {
          const record = records.get(expected.id);
          expect(record, `${scenario.name}: missing ${expected.id}`).toBeDefined();
          if (!record) continue;
          await record.grid.flush();
          expect(record.grid.render()).toBe(expected.render);
          expect(record.output).toEqual({ text: expected.rawOutput, produced: expected.produced });
          expect(
            terminalReadFor(
              { info: record.info, output: record.output.text, produced: record.output.produced },
              {},
            ).output,
          ).toBe(expected.readOutput);
          expect(record.exited).toBe(expected.exited);
          expect(record.info.cols).toBe(expected.cols);
          expect(record.info.rows).toBe(expected.rows);
        }
        expect(removal).toEqual(scenario.expected.removal);
      } finally {
        for (const record of records.values()) record.grid.dispose();
      }
    });
  }
});
