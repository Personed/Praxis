import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/terminal-summary.json";
import type { TerminalInfo } from "../../shared/contracts";
import { summarizeTerminalRecords } from "./terminal-summary";

type FixtureRecord = {
  info: TerminalInfo;
  rendered: string;
};

type FixtureCase = {
  name: string;
  filter: { sessionId?: string | null; workspaceId?: string | null };
  records: FixtureRecord[];
  expected: string;
};

describe("terminal summary Rust parity", () => {
  it.each((fixture as { cases: FixtureCase[] }).cases)("$name", (testCase) => {
    const actual = summarizeTerminalRecords(
      testCase.records.map((record) => ({
        info: record.info,
        render: () => record.rendered,
      })),
      {
        ...(testCase.filter.sessionId != null ? { sessionId: testCase.filter.sessionId } : {}),
        ...(testCase.filter.workspaceId != null
          ? { workspaceId: testCase.filter.workspaceId }
          : {}),
      },
    );
    expect(actual).toBe(testCase.expected);
  });
});
