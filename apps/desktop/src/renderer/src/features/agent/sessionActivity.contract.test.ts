import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../../shared/contracts";
import {
  activityFromSnapshot,
  affectsActivity,
  mergeActivitySnapshots,
  reduceActivity,
  type SessionActivity,
} from "./agentEventHub";

type SessionActivityFixture = {
  version: number;
  cases: {
    name: string;
    operation: "reduce" | "snapshot" | "affects" | "merge";
    input: never;
    expected: unknown;
  }[];
};

describe("session activity shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/session-activity.cases.json"),
      "utf8",
    ),
  ) as SessionActivityFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "reduce") {
        const input = testCase.input as unknown as {
          current: SessionActivity | null;
          event: AgentEvent;
          watched: boolean;
        };
        expect(reduceActivity(input.current ?? undefined, input.event, input.watched)).toEqual(
          testCase.expected,
        );
      } else if (testCase.operation === "snapshot") {
        const input = testCase.input as unknown as {
          current: SessionActivity | null;
          snapshot: { eventCursor: number; pendingInputRequestIds: string[] };
          sessionStatus: string;
        };
        expect(
          activityFromSnapshot(input.current ?? undefined, input.snapshot, input.sessionStatus),
        ).toEqual(testCase.expected);
      } else if (testCase.operation === "affects") {
        const input = testCase.input as unknown as { event: AgentEvent };
        expect(affectsActivity(input.event)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as {
          current: Record<string, SessionActivity>;
          sessions: Array<{
            id: string;
            status: string;
            activitySnapshot?: { eventCursor: number; pendingInputRequestIds: string[] };
          }>;
        };
        expect(mergeActivitySnapshots(input.current, input.sessions)).toEqual(testCase.expected);
      }
    });
  }
});
