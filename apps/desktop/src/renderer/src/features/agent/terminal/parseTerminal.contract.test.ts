import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTerminalOutput } from "./parseTerminal";

type Fixture = {
  version: number;
  cases: {
    name: string;
    input: { name: string; args: unknown; output: string };
    expected: unknown;
  }[];
};

describe("terminal output shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../../ui-contracts/agent/terminal-output.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(
        parseTerminalOutput(testCase.input.name, testCase.input.args, testCase.input.output),
      ).toEqual(testCase.expected);
    });
  }
});
