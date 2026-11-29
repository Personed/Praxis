import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AutomationSchedule,
  findMissedAutomationOccurrences,
  localDateTimeToInstant,
  nextAutomationOccurrence,
} from "./automation-schedule";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/automation-schedule.cases.json"), "utf8"),
) as Fixture;

function capture(run: () => unknown): unknown {
  try {
    return { status: "ok", value: run() ?? null };
  } catch (error) {
    return { status: "error", error: error instanceof Error ? error.message : String(error) };
  }
}

describe("automation schedule shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(32));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        schedule?: AutomationSchedule;
        timeZone?: string;
        after?: string;
        through?: string;
        value?: string;
      };
      const actual = capture(() =>
        testCase.operation === "next"
          ? nextAutomationOccurrence(
              input.schedule as AutomationSchedule,
              input.timeZone ?? "",
              input.after ?? "",
            )
          : testCase.operation === "local"
            ? localDateTimeToInstant(input.value ?? "", input.timeZone ?? "")
            : findMissedAutomationOccurrences(
                input.schedule as AutomationSchedule,
                input.timeZone ?? "",
                input.after ?? "",
                input.through ?? "",
              ),
      );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
