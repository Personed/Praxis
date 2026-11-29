import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectTodoChanges } from "./TodosCard";

type Fixture = {
  version: number;
  cases: { name: string; input: { previous: never[]; next: never[] }; expected: unknown }[];
};

describe("todo changes shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/todo-changes.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(detectTodoChanges(testCase.input.previous, testCase.input.next)).toEqual(
        testCase.expected,
      );
    });
  }
});
