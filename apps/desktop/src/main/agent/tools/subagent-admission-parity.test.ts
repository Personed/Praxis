import { describe, expect, it } from "vitest";
import fixture from "../../../../../../crates/modus-agent-runtime/tests/fixtures/subagent-admission.json";
import { subagentAdmissionDecision } from "./subagent-tools";

describe("SEC-10 subagent admission Rust parity vectors", () => {
  it("matches committed positive and negative decisions", () => {
    for (const testCase of fixture.cases) {
      const decision = subagentAdmissionDecision(
        testCase.explicit ?? undefined,
        testCase.available,
      );
      expect(decision.allowed, testCase.name).toBe(testCase.allowed);
      expect(decision.explicit, testCase.name).toBe(testCase.explicitDecision);
    }
  });
});
