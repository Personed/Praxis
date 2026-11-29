import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { designEventToPromptInput } from "./ChatPane";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: Parameters<typeof designEventToPromptInput>[0];
    expected: unknown;
  }[];
};

describe("design prompt input shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/design-prompt.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () =>
      expect(designEventToPromptInput(testCase.input)).toEqual(testCase.expected),
    );
  }
});
