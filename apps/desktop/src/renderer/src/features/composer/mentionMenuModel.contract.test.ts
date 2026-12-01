import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ContextSuggestion } from "../../../../shared/contracts";
import {
  buildMentionRows,
  getMentionQuery,
  isMentionMenuOpen,
  type MentionRow,
  moveMentionActiveIndex,
  normalizeMentionActiveIndex,
} from "./mentionMenuModel";

type MentionFixture = {
  version: number;
  cases: {
    name: string;
    operation: "query" | "rows" | "open" | "normalize" | "move";
    input: never;
    expected: unknown;
  }[];
};

describe("mention menu shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/mention-menu.cases.json"),
      "utf8",
    ),
  ) as MentionFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as never;
      if (testCase.operation === "query") {
        expect(getMentionQuery(input as unknown as string) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "rows") {
        const rowsInput = input as unknown as {
          view: "root" | "file" | "past-chat" | "terminal";
          query: string;
          results: ContextSuggestion[];
          expanded: boolean;
          workspaceId: string | undefined;
        };
        expect(buildMentionRows(rowsInput)).toEqual(testCase.expected);
      } else if (testCase.operation === "open") {
        const openInput = input as unknown as {
          ready: boolean;
          view: "root" | "file" | "past-chat" | "terminal";
          rows: MentionRow[];
        };
        expect(isMentionMenuOpen(openInput.ready, openInput.view, openInput.rows)).toBe(
          testCase.expected,
        );
      } else if (testCase.operation === "normalize") {
        const moveInput = input as unknown as { rows: MentionRow[]; index: number };
        expect(normalizeMentionActiveIndex(moveInput.rows, moveInput.index)).toBe(
          testCase.expected,
        );
      } else {
        const moveInput = input as unknown as { rows: MentionRow[]; index: number; delta: number };
        expect(moveMentionActiveIndex(moveInput.rows, moveInput.index, moveInput.delta)).toBe(
          testCase.expected,
        );
      }
    });
  }
});
