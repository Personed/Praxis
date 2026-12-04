import { describe, expect, it } from "vitest";
import fixture from "../../../../../../crates/modus-terminal-core/tests/fixtures/terminal-ownership.json";
import { terminalOperationIsOwned } from "./terminal-tools";

describe("SEC-05 terminal ownership Rust parity vectors", () => {
  it("matches committed positive and negative decisions", () => {
    for (const testCase of fixture.cases) {
      expect(
        terminalOperationIsOwned(
          {
            ...(testCase.terminalSessionId ? { sessionId: testCase.terminalSessionId } : {}),
            origin: testCase.terminalOrigin as "user" | "agent",
            workspaceId: testCase.terminalWorkspaceId,
          },
          {
            ...(testCase.contextSessionId ? { sessionId: testCase.contextSessionId } : {}),
            workspaceId: testCase.contextWorkspaceId,
          },
        ),
        testCase.name,
      ).toBe(testCase.allowed);
    }
  });
});
