import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addContextItemToDraft,
  addDesignAnnotationToDraft,
  createEmptyChatComposerDraft,
} from "./ChatPane";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};

describe("chat composer draft shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/composer-draft.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as never as {
        draft?: Parameters<typeof addContextItemToDraft>[0];
        item?: Parameters<typeof addContextItemToDraft>[1];
        event?: Parameters<typeof addDesignAnnotationToDraft>[1];
      };
      const actual =
        testCase.operation === "empty"
          ? createEmptyChatComposerDraft()
          : testCase.operation === "add-context"
            ? addContextItemToDraft(input.draft!, input.item!)
            : addDesignAnnotationToDraft(input.draft!, input.event!);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
