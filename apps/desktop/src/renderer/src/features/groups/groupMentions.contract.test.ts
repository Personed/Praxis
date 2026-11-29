import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activeMentionQuery, mentionSuggestions } from "./groupMentions";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("group mentions shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/group-mentions.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "active"
          ? activeMentionQuery(
              input.text as Parameters<typeof activeMentionQuery>[0],
              input.caret as Parameters<typeof activeMentionQuery>[1],
            )
          : mentionSuggestions(
              input.query as Parameters<typeof mentionSuggestions>[0],
              input.members as Parameters<typeof mentionSuggestions>[1],
            );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
