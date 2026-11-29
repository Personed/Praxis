import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  basename,
  cleanUrl,
  getUrls,
  integrationName,
  isExternalSourceTool,
  isFileReadTool,
  type RunSource,
  sourceKey,
  sourceKindForUrl,
  utf8ByteLength,
} from "./runSources";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/run-source-helpers.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("run source helpers shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(23));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        text?: string;
        maximum?: number;
        raw?: string;
        toolName?: string;
        href?: string;
        path?: string;
        source?: RunSource;
      };
      let actual: unknown;
      try {
        actual =
          testCase.operation === "utf8"
            ? (utf8ByteLength(input.text ?? "", input.maximum) ?? "")
            : testCase.operation === "clean"
              ? (cleanUrl(input.raw ?? "") ?? "")
              : testCase.operation === "urls"
                ? getUrls(input.text ?? "")
                : testCase.operation === "integration"
                  ? (integrationName(input.toolName ?? "") ?? "")
                  : testCase.operation === "external"
                    ? isExternalSourceTool(input.toolName ?? "")
                    : testCase.operation === "filetool"
                      ? isFileReadTool(input.toolName ?? "")
                      : testCase.operation === "kind"
                        ? sourceKindForUrl(input.href ?? "")
                        : testCase.operation === "basename"
                          ? basename(input.path ?? "")
                          : sourceKey(input.source ?? { id: "", kind: "file", label: "" });
      } catch (error) {
        actual =
          error instanceof Error && error.name === "RunSourceCollectionLimitError"
            ? "limit"
            : "error";
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
