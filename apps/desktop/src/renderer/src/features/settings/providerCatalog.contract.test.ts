import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareModelConfig,
  modelMatchesFilter,
  modelMatchesQuery,
  normalizeSearchValue,
  providerMatchesQuery,
  providerStatus,
} from "./providerCatalogModel";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};

describe("provider catalog shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/provider-catalog.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      let actual: unknown;
      if (testCase.operation === "providerStatus") {
        actual = providerStatus(input.provider as Parameters<typeof providerStatus>[0]);
      } else if (testCase.operation === "normalize") {
        actual = normalizeSearchValue(input.value as string);
      } else if (testCase.operation === "providerQuery") {
        actual = providerMatchesQuery(
          input.provider as Parameters<typeof providerMatchesQuery>[0],
          input.query as string,
        );
      } else if (testCase.operation === "compareModels") {
        actual = compareModelConfig(
          input.a as Parameters<typeof compareModelConfig>[0],
          input.b as Parameters<typeof compareModelConfig>[1],
        );
      } else if (testCase.operation === "modelFilter") {
        actual = modelMatchesFilter(
          input.model as Parameters<typeof modelMatchesFilter>[0],
          input.filter as Parameters<typeof modelMatchesFilter>[1],
        );
      } else {
        actual = modelMatchesQuery(
          input.model as Parameters<typeof modelMatchesQuery>[0],
          input.query as string,
        );
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
