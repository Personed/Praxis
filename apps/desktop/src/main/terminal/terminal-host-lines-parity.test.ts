import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/host-lines.json";
import { pushHostEventLines } from "./terminal-host-lines";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("terminal host line reader Rust parity", () => {
  it("splits newline-delimited events exactly like the fixtures", () => {
    for (const row of fixture.streams as Row[]) {
      let buffer = "";
      const events: unknown[] = [];
      for (const chunk of row.chunks as string[]) {
        const split = pushHostEventLines(buffer, chunk);
        buffer = split.buffer;
        events.push(...split.lines.map((line) => JSON.parse(line)));
      }
      expect(events, row.name).toEqual(row.expectedEvents);
      expect(buffer, row.name).toBe(row.expectedBuffer);
    }
  });
});
