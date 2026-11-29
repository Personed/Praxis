import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

type Fixture = {
  version: number;
  cases: {
    name: string;
    steps: {
      op: "remember" | "read";
      sessionId: string;
      scrollTop?: number;
      expected?: number | null;
    }[];
  }[];
};

describe("session scroll memory shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/session-scroll-memory.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, async () => {
      vi.resetModules();
      const memory = await import("./sessionScrollMemory");
      for (const step of testCase.steps) {
        if (step.op === "remember") {
          memory.rememberSessionScroll(step.sessionId, step.scrollTop ?? 0);
        } else {
          expect(memory.readSessionScroll(step.sessionId) ?? null).toBe(step.expected ?? null);
        }
      }
    });
  }
});
