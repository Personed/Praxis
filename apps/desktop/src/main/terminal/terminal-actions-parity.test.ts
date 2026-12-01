import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TerminalInfo } from "../../shared/contracts";
import {
  acceptsTerminalInput,
  removeTerminalRecord,
  resizeTerminalRecord,
  shouldKillTerminal,
  type TerminalActionRecord,
  terminalInfos,
} from "./terminal-actions";
import { applyTerminalHostEvent } from "./terminal-host-events";

type Record = TerminalActionRecord & { output: { text: string; produced: number } };

type Operation =
  | { op: "acceptsInput"; id: string; expected: boolean }
  | { op: "resize"; id: string; cols: number; rows: number; expected: boolean }
  | { op: "shouldKill"; id: string; expected: boolean }
  | { op: "list"; expectedInfos: TerminalInfo[] }
  | { op: "remove"; id: string; expected: { found: boolean; wasRunning?: boolean } }
  | { op: "applyExit"; id: string; exitCode?: number; endedAt: string };

type Scenario = {
  name: string;
  infos: TerminalInfo[];
  operations: Operation[];
  expectedIds: string[];
  expectedInfos: TerminalInfo[];
};

const fixture = JSON.parse(
  readFileSync("../../crates/modus-terminal-core/tests/fixtures/terminal-actions.json", "utf8"),
) as { scenarios: Scenario[] };

describe("terminal action Rust parity", () => {
  for (const scenario of fixture.scenarios) {
    it(`matches Rust for ${scenario.name}`, () => {
      const records = new Map<string, Record>(
        scenario.infos.map((info) => [
          info.id,
          { info: structuredClone(info), output: { text: "", produced: 0 }, exited: false },
        ]),
      );
      for (const operation of scenario.operations) {
        if (operation.op === "acceptsInput") {
          expect(acceptsTerminalInput(records.get(operation.id))).toBe(operation.expected);
        } else if (operation.op === "resize") {
          expect(
            resizeTerminalRecord(records.get(operation.id), operation.cols, operation.rows),
          ).toBe(operation.expected);
        } else if (operation.op === "shouldKill") {
          expect(shouldKillTerminal(records.get(operation.id))).toBe(operation.expected);
        } else if (operation.op === "list") {
          expect(terminalInfos(records.values())).toEqual(operation.expectedInfos);
        } else if (operation.op === "remove") {
          const actual = removeTerminalRecord(records, operation.id);
          expect(actual !== undefined).toBe(operation.expected.found);
          if (operation.expected.wasRunning !== undefined) {
            expect(actual?.wasRunning).toBe(operation.expected.wasRunning);
          }
        } else {
          applyTerminalHostEvent(
            records,
            {
              type: "exit",
              id: operation.id,
              ...(operation.exitCode !== undefined ? { exit_code: operation.exitCode } : {}),
            },
            operation.endedAt,
          );
        }
      }
      expect([...records.keys()]).toEqual(scenario.expectedIds);
      expect(terminalInfos(records.values())).toEqual(scenario.expectedInfos);
    });
  }
});
