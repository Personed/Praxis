import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CustomProviderConfig } from "../../../../shared/contracts";
import type { SettingsTextFn } from "../../lib/settingsText";
import {
  type CustomModelRow,
  createCustomModelRow,
  detectThinkingPreset,
  keyValueRowsToRecord,
  modelConfigToRow,
  parseOptionalNumber,
  parsePositiveInteger,
  rowProtocol,
  rowThinkingLevelMap,
  rowToModelInput,
  slugifyProviderId,
} from "./provider-form-mapping";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

const ROW_ID = "<row-id>";

/** Encodes the catalog key + params so errors compare without the i18n catalog. */
const catalogKeyText = Object.assign(
  (key: string, vars?: Record<string, string | number>) =>
    JSON.stringify(vars ? { key, params: vars } : { key }),
  { plural: () => "", locale: undefined },
) as unknown as SettingsTextFn;

function normalizeRowIds(row: CustomModelRow): CustomModelRow {
  return {
    ...row,
    rowId: ROW_ID,
    headers: row.headers.map((header) => ({ ...header, rowId: ROW_ID })),
  };
}

function rowFrom(overrides: unknown): CustomModelRow {
  return { ...createCustomModelRow(), ...(overrides as Partial<CustomModelRow>) };
}

function catalogError(run: () => unknown): unknown {
  try {
    return run();
  } catch (error) {
    return { error: JSON.parse((error as Error).message) };
  }
}

/** JSON wire shape: undefined properties disappear, top-level undefined is null. */
function asJson(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

describe("provider form shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/provider-form.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      switch (testCase.operation) {
        case "rows":
          actual = keyValueRowsToRecord(input.rows as Parameters<typeof keyValueRowsToRecord>[0]);
          break;
        case "positive-int":
          actual = parsePositiveInteger(input.value as string | undefined);
          break;
        case "thinking-preset":
          actual = detectThinkingPreset(
            (input.map ?? undefined) as Parameters<typeof detectThinkingPreset>[0],
          );
          break;
        case "create-row":
          actual = normalizeRowIds(createCustomModelRow());
          break;
        case "config-to-row":
          actual = normalizeRowIds(
            modelConfigToRow(input.model as CustomProviderConfig["models"][number]),
          );
          break;
        case "thinking-map":
          actual = rowThinkingLevelMap(rowFrom(input.row));
          break;
        case "protocol":
          actual = rowProtocol(rowFrom(input.row), input.providerApi as string);
          break;
        case "optional-number":
          actual = catalogError(() => parseOptionalNumber(input.value as string, catalogKeyText));
          break;
        case "model-input":
          actual = catalogError(() =>
            rowToModelInput(rowFrom(input.row), input.providerApi as string, catalogKeyText),
          );
          break;
        case "slug":
          actual = slugifyProviderId(input.name as string);
          break;
        default:
          throw new Error(`unknown operation ${testCase.operation}`);
      }
      expect(asJson(actual)).toStrictEqual(testCase.expected);
    });
  }
});
