import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { terminalResizeDimensions } from "./terminalResize";

const fixture = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../ui-contracts/agent/terminal-resize.cases.json"),
    "utf8",
  ),
) as { version: number; cases: { name: string; input: never; expected: unknown }[] };

it("terminal resize dimensions match the shared Rust fixture", () => {
  expect(fixture.version).toBe(1);
  expect(fixture.cases).toHaveLength(6);
  for (const testCase of fixture.cases) {
    const input = testCase.input as { cols: number; rows: number };
    expect(terminalResizeDimensions(input.cols, input.rows), testCase.name).toEqual(
      testCase.expected,
    );
  }
});
