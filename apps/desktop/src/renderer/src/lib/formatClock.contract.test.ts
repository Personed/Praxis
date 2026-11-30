import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatClockCore } from "./formatClock";

type Case = {
  input: {
    name: string;
    ms: number;
    startOfTodayMs: number;
    locale: string | null;
    timeZone: string;
    hourCycle: Intl.DateTimeFormatOptions["hourCycle"] | null;
  };
  expected: string;
};

describe("format clock Rust contract cases", () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, "../../../../ui-contracts/agent/format-clock.cases.json"), "utf8"),
  ) as { cases: Case[] };

  it.each(fixture.cases)("%s", ({ input, expected }) => {
    expect(
      formatClockCore(
        input.ms,
        input.startOfTodayMs,
        input.locale ?? undefined,
        input.timeZone,
        input.hourCycle ?? undefined,
      ),
    ).toBe(expected);
  });
});
