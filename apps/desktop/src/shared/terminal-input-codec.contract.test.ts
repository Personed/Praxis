import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TerminalInputCodec } from "./terminal-input-codec";

const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/terminal-input-codec.cases.json"), "utf8"),
) as {
  version: number;
  cases: Array<{ name: string; chunks: number[][]; emitted: string[]; flush: string }>;
};

it("terminal input codec matches the shared Rust fixture", () => {
  expect(fixture.version).toBe(1);
  expect(fixture.cases).toHaveLength(7);
  for (const testCase of fixture.cases) {
    const codec = new TerminalInputCodec();
    const emitted = testCase.chunks.map((chunk) => codec.encode(String.fromCharCode(...chunk)));
    expect(emitted, testCase.name).toEqual(testCase.emitted);
    expect(codec.flush(), testCase.name).toBe(testCase.flush);
  }
});
