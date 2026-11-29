import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { volumeFromPercent } from "./volume";
import { keyboardInput, renderSize, startupArguments } from "./wide-protocol";

type Fixture = {
  cases: {
    name: string;
    kind: "render" | "keyboard" | "startup" | "volume";
    input: unknown;
    expected: unknown;
  }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/doom-protocol.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("doom protocol shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(41));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as { width: number; height: number };
      const actual =
        testCase.kind === "render"
          ? renderSize(input.width, input.height)
          : testCase.kind === "keyboard"
            ? keyboardInput(testCase.input as number)
            : testCase.kind === "startup"
              ? startupArguments(input)
              : volumeFromPercent(testCase.input);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
