import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isMentionHref, linkMentionsInMarkdown, mentionHref, splitMentions } from "./groupMentions";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("markdown mentions shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/markdown-mentions.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      const actual =
        testCase.operation === "split"
          ? splitMentions(
              input.text as string,
              input.members as Parameters<typeof splitMentions>[1],
            )
          : testCase.operation === "link"
            ? linkMentionsInMarkdown(
                input.markdown as string,
                input.members as Parameters<typeof linkMentionsInMarkdown>[1],
              )
            : testCase.operation === "href"
              ? mentionHref(input.ids as string[])
              : isMentionHref(input.href as string);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
