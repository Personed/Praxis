import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { materialIconFileName, materialIconIdForEntry, materialIconIdForFile } from "./fileIcons";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, never>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/material-icons.cases.json"),
    "utf8",
  ),
) as Fixture;

describe("material icon shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(12));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as unknown as {
        manifest: Parameters<typeof materialIconIdForFile>[1];
        path?: string;
        kind?: "file" | "directory";
        name?: string;
        relativePath?: string;
        expanded?: boolean;
        id?: string;
      };
      const actual =
        testCase.operation === "file"
          ? materialIconIdForFile(input.path ?? "", input.manifest)
          : testCase.operation === "entry"
            ? materialIconIdForEntry(
                {
                  kind: input.kind ?? "file",
                  name: input.name ?? "",
                  relativePath: input.relativePath ?? "",
                },
                input.expanded ?? false,
                input.manifest,
              )
            : materialIconFileName(input.id ?? "", input.manifest);
      expect(actual ?? "").toEqual(testCase.expected);
    });
  }
});
