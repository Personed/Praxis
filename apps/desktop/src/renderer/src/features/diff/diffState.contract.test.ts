import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { splitPath } from "./changeScopes";
import { pruneExpandedKeys, pruneRecordKeys, toggleKey } from "./DiffPanel";

type Fixture = {
  toggle: Array<{ name: string; input: string[]; key: string; expected: string[] }>;
  pruneExpanded: Array<{ name: string; input: string[]; valid: string[]; expected: string[] }>;
  pruneRecord: Array<{
    name: string;
    input: Record<string, unknown>;
    valid: string[];
    expected: Record<string, unknown>;
  }>;
  splitPath: Array<{ name: string; input: string; expected: { dir: string; name: string } }>;
};

it("matches the shared diff UI state fixture", () => {
  const fixture = JSON.parse(
    readFileSync("ui-contracts/agent/diff-state.cases.json", "utf8"),
  ) as Fixture;

  for (const testCase of fixture.toggle) {
    expect([...toggleKey(new Set(testCase.input), testCase.key)], testCase.name).toEqual(
      testCase.expected,
    );
  }
  for (const testCase of fixture.pruneExpanded) {
    expect([...pruneExpandedKeys(new Set(testCase.input), testCase.valid)], testCase.name).toEqual(
      testCase.expected,
    );
  }
  for (const testCase of fixture.pruneRecord) {
    expect(pruneRecordKeys(testCase.input, testCase.valid), testCase.name).toEqual(
      testCase.expected,
    );
  }
  for (const testCase of fixture.splitPath) {
    expect(splitPath(testCase.input), testCase.name).toEqual(testCase.expected);
  }
});
