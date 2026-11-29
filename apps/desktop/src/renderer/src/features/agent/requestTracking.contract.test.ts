import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../../shared/contracts";
import { latestPendingPermissionRequest } from "./permissionRequests";
import { latestPendingQuestionRequest } from "./questionRequests";

type Fixture = {
  version: number;
  cases: {
    name: string;
    operation: "permission" | "question";
    input: { events: { event: AgentEvent }[] };
    expected: unknown;
  }[];
};

describe("request tracking shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/request-tracking.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const actual =
        testCase.operation === "permission"
          ? latestPendingPermissionRequest(testCase.input.events)
          : latestPendingQuestionRequest(testCase.input.events);
      expect(actual ?? null).toEqual(testCase.expected);
    });
  }
});
