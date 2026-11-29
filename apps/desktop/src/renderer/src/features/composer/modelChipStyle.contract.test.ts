import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MODEL_CHIP_BASE,
  MODEL_CHIP_INTERACTIVE,
  MODEL_CHIP_TONE,
  MODEL_CHIP_WARNING,
} from "./modelChipStyle";

const values: Record<string, string> = {
  base: MODEL_CHIP_BASE,
  tone: MODEL_CHIP_TONE,
  interactive: MODEL_CHIP_INTERACTIVE,
  warning: MODEL_CHIP_WARNING,
};

describe("model chip style Rust contract cases", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/model-chip-style.cases.json"),
      "utf8",
    ),
  ) as { cases: { input: string; expected: string | null }[] };

  it.each(fixture.cases)("matches $input", ({ input, expected }) => {
    expect(values[input] ?? null).toBe(expected);
  });
});
