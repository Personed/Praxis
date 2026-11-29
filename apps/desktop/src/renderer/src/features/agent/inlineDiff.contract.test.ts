import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeEditInlineDiff,
  computeWriteInlineDiff,
  inlineDiffFromToolArgs,
  toolTargetPath,
} from "./diff/computeInlineDiff";

type Fixture = {
  version: number;
  cases: {
    name: string;
    operation: "write" | "edit" | "tool" | "targetPath";
    input: Record<string, unknown>;
    expected: unknown;
  }[];
};

describe("inline diff shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/inline-diff.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      const options = (input.options ?? undefined) as
        | { context?: number; maxLines?: number }
        | undefined;
      let actual: unknown;
      if (testCase.operation === "write") {
        actual = computeWriteInlineDiff(input.content as string, options);
      } else if (testCase.operation === "edit") {
        actual = computeEditInlineDiff(
          input.edits as { oldText: string; newText: string }[],
          options,
        );
      } else if (testCase.operation === "tool") {
        actual = inlineDiffFromToolArgs(input.name as string, input.args, options) ?? null;
      } else {
        actual = toolTargetPath(input.args) ?? null;
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
