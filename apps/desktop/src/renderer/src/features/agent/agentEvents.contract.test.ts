import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AgentEventItem,
  appendAgentEvents,
  appendUniqueAgentEvents,
  prependAgentEventPage,
} from "./agentEventHub";

type Fixture = {
  version: number;
  cases: {
    name: string;
    operation: "append" | "appendUnique" | "prepend";
    input: {
      events?: AgentEventItem[];
      nextItems?: AgentEventItem[];
      current?: AgentEventItem[];
      older?: AgentEventItem[];
    };
    expected: unknown;
  }[];
};

describe("agent event folding shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/agent-events.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      const actual =
        testCase.operation === "append"
          ? appendAgentEvents(input.events ?? [], input.nextItems ?? [])
          : testCase.operation === "appendUnique"
            ? appendUniqueAgentEvents(input.events ?? [], input.nextItems ?? [])
            : prependAgentEventPage(input.current ?? [], input.older ?? []);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
