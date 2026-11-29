import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type FilesSearchPluralBase,
  type FilesSearchTextKey,
  filesSearchPluralText,
  filesSearchText,
  type GroupPluralTextBase,
  type GroupTextKey,
  groupPluralText,
  groupText,
  isLegacyWaitingForYouBody,
  localizeGroupStatusBody,
  matchGroupStatusBody,
} from "./group-room-locale";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/group-room-text.cases.json"), "utf8"),
) as Fixture;

describe("group room text shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(51));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        key?: string;
        base?: string;
        count?: number;
        locale?: string | null;
        vars?: Record<string, string | number>;
        body?: string;
      };
      const actual: unknown =
        testCase.operation === "groupText"
          ? groupText(input.key as GroupTextKey, input.locale, input.vars)
          : testCase.operation === "groupPlural"
            ? groupPluralText(
                input.base as GroupPluralTextBase,
                input.count ?? 0,
                input.locale,
                input.vars,
              )
            : testCase.operation === "filesText"
              ? filesSearchText(input.key as FilesSearchTextKey, input.locale, input.vars)
              : testCase.operation === "filesPlural"
                ? filesSearchPluralText(
                    input.base as FilesSearchPluralBase,
                    input.count ?? 0,
                    input.locale,
                    input.vars,
                  )
                : testCase.operation === "matchStatus"
                  ? matchGroupStatusBody(input.body ?? "")
                  : testCase.operation === "localizeStatus"
                    ? localizeGroupStatusBody(input.body ?? "", input.locale)
                    : isLegacyWaitingForYouBody(input.body ?? "");
      expect(actual).toEqual(testCase.expected);
    });
  }
});
