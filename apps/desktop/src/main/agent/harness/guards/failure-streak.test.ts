import { describe, expect, it } from "vitest";
import type { AdaptiveFailureAttemptStatus } from "../../../../shared/contracts";
import { createFailureAttempt } from "../failure-intelligence";
import { detectFailureLoop } from "./failure-loop-guard";

describe("consecutive failures", () => {
  const run = (states: AdaptiveFailureAttemptStatus[]) =>
    detectFailureLoop({
      attempts: states.map((status, i) =>
        createFailureAttempt({
          sessionId: "session",
          runId: "run",
          strategyCode: `strategy_${i}`,
          reasonCode: "checked",
          status,
        }),
      ),
      repeatTools: [],
    });
  it("resets at each non-failure status", () => {
    for (const boundary of ["supported", "tested", "unknown"] as const) {
      expect(run(["failed", "failed", "failed", boundary, "failed", "failed"])).toBeUndefined();
      expect(run(["failed", "failed", "failed", "failed", "failed", boundary])).toBeUndefined();
    }
  });
  it("counts only the current suffix including discarded attempts", () => {
    const action = run(["failed", "tested", "failed", "discarded", "failed", "failed", "failed"]);
    expect(action?.action).toBe("circuit_break");
    expect(action?.reasonCodes).toContain("failures_5");
  });
});
