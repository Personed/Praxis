import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-grid.json";
import { TerminalGrid } from "./terminal-grid";

// Shared with crates/modus-terminal-core/tests/grid_parity.rs. Expected values
// in the fixture are generated from this xterm-backed implementation.

type GridCase = {
  name: string;
  cols: number;
  rows: number;
  ops: Array<{ write?: string; resize?: { cols: number; rows: number } }>;
  expected: { scrollback: string; produced: number; screen: string; render: string };
};

describe("terminal grid Rust parity", () => {
  for (const testCase of fixture.cases as GridCase[]) {
    it(`projects ${testCase.name} exactly like the fixture`, async () => {
      const grid = new TerminalGrid(testCase.cols, testCase.rows);
      try {
        for (const op of testCase.ops) {
          if (op.write !== undefined) {
            grid.write(op.write);
            await grid.flush();
          } else if (op.resize) {
            grid.resize(op.resize.cols, op.resize.rows);
          }
        }
        await grid.flush();
        expect(grid.scrollback).toBe(testCase.expected.scrollback);
        expect(grid.produced).toBe(testCase.expected.produced);
        expect(grid.screen()).toBe(testCase.expected.screen);
        expect(grid.render()).toBe(testCase.expected.render);
      } finally {
        grid.dispose();
      }
    });
  }
});
