import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { languageForPath } from "./codeHighlight";

type Fixture = {
  version: number;
  cases: { name: string; input: { path?: string | null }; expected: unknown }[];
};

describe("code language shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../ui-contracts/agent/code-language.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(languageForPath(testCase.input.path ?? undefined) ?? null).toBe(testCase.expected);
    });
  }
});
