import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/agent-run.json";
import type { TerminalInfo } from "../../shared/contracts";
import {
  backgroundYieldMs,
  commandYieldMs,
  findReusableBackgroundTerminalRecord,
  readYieldMs,
  readyProbeSignal,
  readyProbes,
} from "./terminal-agent-run";

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with Rust.
type Row = Record<string, any>;

describe("terminal agent run Rust parity", () => {
  it("clamps yield windows exactly like the fixtures", () => {
    for (const row of fixture.yields as Row[]) {
      const input = row.input ?? undefined;
      const actual =
        row.kind === "command"
          ? commandYieldMs(input)
          : row.kind === "background"
            ? backgroundYieldMs(input)
            : readYieldMs(input);
      expect(actual).toBe(row.expected);
    }
  });

  it("orders readiness probes exactly like the fixtures", () => {
    for (const row of fixture.ready as Row[]) {
      const actual = readyProbes(row.input).map((probe) => ({
        kind: probe.kind,
        signal: readyProbeSignal(probe),
      }));
      expect(actual, row.name).toEqual(row.expected);
    }
  });

  it("finds reusable background terminals exactly like the fixtures", () => {
    for (const row of fixture.reuse as Row[]) {
      const actual = findReusableBackgroundTerminalRecord(
        row.records as Array<{ exited: boolean; info: TerminalInfo }>,
        row.input,
      );
      expect(actual?.info.id ?? null, row.name).toBe(row.expected);
    }
  });
});
