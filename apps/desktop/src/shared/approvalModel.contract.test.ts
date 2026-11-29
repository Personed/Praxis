import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_MODES,
  type ApprovalModeMeta,
  actionRisk,
  isApprovalMode,
  shouldPrompt,
} from "./approval";
import type { ApprovalMode, PermissionAction } from "./contracts";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/approval-model.cases.json"), "utf8"),
) as Fixture;

describe("approval model shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(21));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        action?: PermissionAction;
        mode?: ApprovalMode;
        dangerous?: boolean;
        value?: string;
      };
      const actual: unknown =
        testCase.operation === "modes"
          ? APPROVAL_MODES.map((mode: ApprovalModeMeta) => ({ ...mode }))
          : testCase.operation === "risk"
            ? actionRisk(input.action ?? "file.write")
            : testCase.operation === "prompt"
              ? shouldPrompt(
                  input.mode ?? "request-approval",
                  input.action ?? "file.write",
                  input.dangerous ?? false,
                )
              : isApprovalMode(input.value);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
