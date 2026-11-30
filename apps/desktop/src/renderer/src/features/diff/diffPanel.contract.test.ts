import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGE_SCOPES, SCOPE_META } from "./changeScopes";
import { previewRequestKey } from "./FileDiffPreview";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("diff panel shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/diff-panel.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "scopes") {
        expect([...CHANGE_SCOPES]).toEqual(testCase.expected);
      } else if (testCase.operation === "scopeMeta") {
        expect(SCOPE_META[testCase.input.scope as keyof typeof SCOPE_META] ?? null).toEqual(
          testCase.expected,
        );
      } else {
        expect(
          previewRequestKey(testCase.input as Parameters<typeof previewRequestKey>[0]),
        ).toEqual(testCase.expected);
      }
    });
  }
});
