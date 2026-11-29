import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextStreamingIndex } from "./MarkdownMessage";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: { text: string; index: number; elapsed: number };
    expected: number;
  }[];
};

describe("streaming index shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/streaming-index.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        nextStreamingIndex(testCase.input.text, testCase.input.index, testCase.input.elapsed),
      ).toBe(testCase.expected);
    });
  }
});
