import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ComposerKeyboardAction,
  type ComposerKeyboardInput,
  resolveComposerKeyboardAction,
} from "./composerKeyboardModel";

type KeyboardFixture = {
  version: number;
  defaults: ComposerKeyboardInput;
  cases: Array<{
    name: string;
    input: Partial<ComposerKeyboardInput>;
    expected: ComposerKeyboardAction;
  }>;
};

const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../../../ui-contracts/composer/keyboard.cases.json"), "utf8"),
) as KeyboardFixture;

describe("composer keyboard cross-language contract", () => {
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(resolveComposerKeyboardAction({ ...fixture.defaults, ...testCase.input })).toEqual(
        testCase.expected,
      );
    });
  }
});
