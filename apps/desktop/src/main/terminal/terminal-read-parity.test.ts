import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-read.json";
import { terminalReadFor, terminalReadNeedsWait } from "./terminal-read";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("terminal read Rust parity", () => {
  it("projects reads exactly like the fixtures", () => {
    for (const row of fixture.reads as Row[]) {
      const actual = terminalReadFor(row.snapshot, row.input);
      expect(actual, row.name).toEqual(row.expected);
    }
  });

  it("decides read waits exactly like the fixtures", () => {
    for (const row of fixture.waits as Row[]) {
      expect(terminalReadNeedsWait(row.exited, row.produced, row.sinceCursor), row.name).toBe(
        row.expected,
      );
    }
  });
});
