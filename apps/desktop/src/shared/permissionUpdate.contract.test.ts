import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UpdateState } from "./contracts";
import { describeToolCall, editDiff } from "./permission-summary";
import { hasPendingDownloadedUpdate } from "./update-restore";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/permission-update.cases.json"), "utf8"),
) as Fixture;

describe("permission summary and update restore shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(30));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        toolName?: string;
        input?: unknown;
        status?: string;
      };
      const actual: unknown =
        testCase.operation === "editDiff"
          ? editDiff(input)
          : testCase.operation === "describe"
            ? describeToolCall(input.toolName ?? "", input.input)
            : hasPendingDownloadedUpdate(input as unknown as UpdateState);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
