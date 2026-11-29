import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveGroupRoomLocale } from "./group-room-locale";
import { fillCatalogText, lookupCatalogText } from "./i18n-catalog";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/i18n-catalog.cases.json"), "utf8"),
) as Fixture;

describe("i18n catalog shared contract", () => {
  it("has fixture cases", () => expect(fixture.cases.length).toBe(8));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        tag?: string;
        english?: Record<string, string>;
        localized?: Record<string, string>;
        key?: string;
        template?: string;
        vars?: Record<string, string | number> | null;
      };
      const actual =
        testCase.operation === "locale"
          ? resolveGroupRoomLocale(input.tag)
          : testCase.operation === "lookup"
            ? lookupCatalogText(input.english ?? {}, input.localized, input.key ?? "")
            : fillCatalogText(input.template ?? "", input.vars ?? undefined);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
