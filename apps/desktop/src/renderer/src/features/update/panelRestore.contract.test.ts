import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeBrowserViewBounds, sameBrowserBounds } from "../browser/browserBounds";
import { isComposerDraftEmpty, isNavigationUntouched, planUiRestore } from "./restoreUiState";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("panel and restore shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/panel-restore.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      switch (testCase.operation) {
        case "bounds":
          actual = computeBrowserViewBounds(
            input.rect as Parameters<typeof computeBrowserViewBounds>[0],
          );
          break;
        case "same-bounds":
          actual = sameBrowserBounds(
            input.previous as Parameters<typeof sameBrowserBounds>[0],
            input.next as Parameters<typeof sameBrowserBounds>[1],
          );
          break;
        case "draft-empty":
          actual = isComposerDraftEmpty(input.draft as Parameters<typeof isComposerDraftEmpty>[0]);
          break;
        case "restore-plan":
          actual = planUiRestore(input.state as Parameters<typeof planUiRestore>[0], {
            workspaceIds: new Set(input.workspaceIds as string[]),
            sessionIds: new Set(input.sessionIds as string[]),
          });
          break;
        default:
          actual = isNavigationUntouched(
            input.current as Parameters<typeof isNavigationUntouched>[0],
            input.defaultWorkspaceId as string | undefined,
          );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
