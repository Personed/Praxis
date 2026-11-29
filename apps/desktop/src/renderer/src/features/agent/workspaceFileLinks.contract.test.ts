import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isWorkspaceFileHref,
  parseModusFileHref,
  toModusFileHref,
  workspacePathFromHref,
} from "./workspaceFileLinks";

type WorkspaceLinksFixture = {
  version: number;
  cases: {
    name: string;
    operation: "is-workspace" | "path-from-href" | "to-modus" | "parse-modus";
    input: never;
    expected: unknown;
  }[];
};

describe("workspace file links shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/workspace-file-links.cases.json"),
      "utf8",
    ),
  ) as WorkspaceLinksFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "is-workspace") {
        const input = testCase.input as unknown as { href: string };
        expect(isWorkspaceFileHref(input.href)).toBe(testCase.expected);
      } else if (testCase.operation === "path-from-href") {
        const input = testCase.input as unknown as { href: string };
        expect(workspacePathFromHref(input.href) ?? null).toBe(testCase.expected);
      } else if (testCase.operation === "to-modus") {
        const input = testCase.input as unknown as { path: string };
        expect(toModusFileHref(input.path)).toBe(testCase.expected);
      } else {
        const input = testCase.input as unknown as { href: string };
        expect(parseModusFileHref(input.href) ?? null).toBe(testCase.expected);
      }
    });
  }
});
