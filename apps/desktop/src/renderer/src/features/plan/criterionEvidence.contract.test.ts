import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { criterionEvidenceStatus } from "./PlanAcceptanceCriteria";

type Fixture = {
  version: number;
  cases: { name: string; input: unknown; expected: unknown }[];
};

describe("criterion evidence shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/criterion-evidence.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      expect(
        criterionEvidenceStatus(
          input.status as Parameters<typeof criterionEvidenceStatus>[0],
          input.evidence as Parameters<typeof criterionEvidenceStatus>[1],
          input.requiredCheckKinds as Parameters<typeof criterionEvidenceStatus>[2],
          (input.currentWorkspaceRevision ?? undefined) as string | undefined,
        ),
      ).toBe(testCase.expected);
    });
  }
});
