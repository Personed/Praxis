import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { humanizeOption, nextAvatarOption } from "./AvatarOptionGroup";

type Fixture = {
  cases: {
    name: string;
    kind: "next" | "humanize";
    input: unknown;
    expected: unknown;
  }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/avatar-options.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("avatar options shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(19));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const actual =
        testCase.kind === "humanize"
          ? humanizeOption(testCase.input as string)
          : (() => {
              const input = testCase.input as {
                options: string[];
                from: string;
                key: string;
                disabled: boolean[];
              };
              return (
                nextAvatarOption(input.options, input.from, input.key, (option) =>
                  Boolean(input.disabled[input.options.indexOf(option)]),
                ) ?? null
              );
            })();
      expect(actual).toEqual(testCase.expected);
    });
  }
});
