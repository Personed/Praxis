import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ModelInfo } from "../../../../shared/contracts";
import { formatTokenCount } from "../../lib/tokenUsage";
import {
  formatRunDuration,
  hasPositiveTokenUsage,
  hasTurnFooterContent,
  type RunResponseModel,
  type RunTokenUsage,
  readRunResponseModel,
  readRunTokenUsage,
  resolveRunModelLabel,
  tokenUsageTotal,
} from "./runMetadata";

type RunMetadataFixture = {
  version: number;
  cases: {
    name: string;
    operation:
      | "read-usage"
      | "read-model"
      | "token-total"
      | "positive-usage"
      | "footer"
      | "model-label"
      | "duration"
      | "token-count";
    input: never;
    expected: unknown;
  }[];
};

describe("run metadata shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/run-metadata.cases.json"),
      "utf8",
    ),
  ) as RunMetadataFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "read-usage") {
        const input = testCase.input as unknown as { value: unknown };
        expect(readRunTokenUsage(input.value) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "read-model") {
        const input = testCase.input as unknown as { value: unknown };
        expect(readRunResponseModel(input.value) ?? null).toEqual(testCase.expected);
      } else if (testCase.operation === "token-total") {
        const input = testCase.input as unknown as { usage: RunTokenUsage };
        expect(tokenUsageTotal(input.usage)).toBe(testCase.expected);
      } else if (testCase.operation === "positive-usage") {
        const input = testCase.input as unknown as { usage: RunTokenUsage | null };
        expect(hasPositiveTokenUsage(input.usage ?? undefined)).toBe(testCase.expected);
      } else if (testCase.operation === "footer") {
        const input = testCase.input as unknown as {
          answer: string | null;
          usage: RunTokenUsage | null;
          modelLabel: string | null;
        };
        expect(
          hasTurnFooterContent(
            input.answer ?? undefined,
            input.usage ?? undefined,
            input.modelLabel ?? undefined,
          ),
        ).toBe(testCase.expected);
      } else if (testCase.operation === "model-label") {
        const input = testCase.input as unknown as {
          models: ModelInfo[];
          responseModel: RunResponseModel | null;
        };
        expect(resolveRunModelLabel(input.models, input.responseModel ?? undefined) ?? null).toBe(
          testCase.expected,
        );
      } else if (testCase.operation === "duration") {
        const input = testCase.input as unknown as {
          startedAt: number;
          userMessageCreatedAt: number | null;
          completedAt: number | null;
        };
        expect(
          formatRunDuration(
            input.startedAt,
            input.userMessageCreatedAt ?? undefined,
            input.completedAt ?? undefined,
          ) ?? null,
        ).toEqual(testCase.expected);
      } else {
        const input = testCase.input as unknown as { value: number };
        expect(formatTokenCount(input.value)).toBe(testCase.expected);
      }
    });
  }
});
