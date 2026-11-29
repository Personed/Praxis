import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { restoreQueuedToDraft } from "./restoreQueued";

type Fixture = {
  version: number;
  cases: { name: string; input: unknown; expected: unknown }[];
};

describe("restore queued shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/restore-queued.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const now = vi.spyOn(Date, "now").mockReturnValue(input.idBase as number);
      try {
        expect(
          restoreQueuedToDraft(
            input.draft as Parameters<typeof restoreQueuedToDraft>[0],
            input.restored as Parameters<typeof restoreQueuedToDraft>[1],
          ),
        ).toEqual(testCase.expected);
      } finally {
        now.mockRestore();
      }
    });
  }
});
