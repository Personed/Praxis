import { describe, expect, it } from "vitest";
import { planBuildQaAcceptsBuilt } from "./plan-build-finalization";

describe("planBuildQaAcceptsBuilt", () => {
  it("rejects missing, failed and incomplete QA proof", () => {
    expect(planBuildQaAcceptsBuilt(undefined)).toBe(false);
    for (const status of [
      "failed",
      "timed_out",
      "cancelled",
      "missing",
      "unavailable",
      "skipped",
      "user_confirmed",
    ] as const) {
      expect(planBuildQaAcceptsBuilt({ required: true, status }), status).toBe(false);
      expect(planBuildQaAcceptsBuilt({ required: false, status }), status).toBe(false);
    }
  });

  it("accepts passed required QA and passed or not-required optional QA", () => {
    expect(planBuildQaAcceptsBuilt({ required: true, status: "passed" })).toBe(true);
    expect(planBuildQaAcceptsBuilt({ required: true, status: "not_required" })).toBe(false);
    expect(planBuildQaAcceptsBuilt({ required: false, status: "passed" })).toBe(true);
    expect(planBuildQaAcceptsBuilt({ required: false, status: "not_required" })).toBe(true);
  });
});
