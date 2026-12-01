import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/run-result.json";
import type { TerminalInfo } from "../../shared/contracts";
import { type RunCommandResult, runCommandResultFor } from "./terminal-run-result";

type FixtureCase = {
  name: string;
  snapshot: {
    info: TerminalInfo;
    rendered: string;
    produced: number;
    background: boolean;
    outputBytes: number | null;
    durationMs: number;
  };
  extra: Partial<RunCommandResult>;
  expected: RunCommandResult;
};

describe("terminal run result Rust parity", () => {
  it.each((fixture as { cases: FixtureCase[] }).cases)("$name", (testCase) => {
    const actual = runCommandResultFor(
      {
        ...testCase.snapshot,
        outputBytes: testCase.snapshot.outputBytes ?? undefined,
      },
      testCase.extra,
    );
    expect(JSON.stringify(actual)).toBe(JSON.stringify(testCase.expected));
  });
});
