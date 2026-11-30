import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  dictationErrorMessage,
  dictationInsertion,
  dictationStatusLabel,
  formatDictationClock,
  isBenignDictationError,
  levelFromTimeDomain,
  mergeTranscript,
  resolveDictationAvailability,
  sharedWordPrefix,
  smoothLevel,
  splitTranscriptWords,
} from "./dictationModel";
import {
  dictationCommitText,
  dictationStopControl,
  dictationToggleAction,
  initialDictationPhase,
  isDictationLive,
  nextDictationPhase,
} from "./dictationSessionModel";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: never; expected: unknown }[];
};
type Num = number | string;
type SampleInput = { samples: (Num | null)[]; kind?: "uint8" | "arrayLike" };

/** Fixture numbers may be JSON numbers or the strings `NaN`, `Infinity`, `-Infinity`, `-0`. */
const num = (value: Num): number =>
  typeof value === "number" ? value : value === "-0" ? -0 : Number(value);

function samplesOf(input: SampleInput): ArrayLike<number> {
  const values = input.samples.map((value) => (value === null ? undefined : num(value)));
  if (input.kind === "uint8") return Uint8Array.from(values as number[]);
  if (input.kind === "arrayLike") {
    const arrayLike: Record<number, number> & { length: number } = { length: values.length };
    values.forEach((value, index) => {
      if (value !== undefined) arrayLike[index] = value;
    });
    return arrayLike;
  }
  return values as number[];
}

// biome-ignore lint/suspicious/noExplicitAny: fixture inputs are validated by the expected values.
function evaluate(operation: string, input: any): unknown {
  switch (operation) {
    case "availability":
      return resolveDictationAvailability(input);
    case "split":
      return splitTranscriptWords(input.text);
    case "merge":
      return mergeTranscript(input.finalText, input.interimText);
    case "insertion":
      return dictationInsertion(input.draftBeforeCaret, input.dictated);
    case "sharedPrefix":
      return sharedWordPrefix(input.previous, input.next);
    case "clock":
      return formatDictationClock(num(input.seconds));
    case "smooth":
      return String(smoothLevel(num(input.previous), num(input.target), num(input.dtSeconds)));
    case "level":
      return String(levelFromTimeDomain(samplesOf(input)));
    case "errorMessage":
      return dictationErrorMessage(input.code);
    case "benign":
      return isBenignDictationError(input.code);
    case "statusLabel":
      return dictationStatusLabel(input.phase) ?? null;
    case "initialPhase":
      return initialDictationPhase(input.available);
    case "live":
      return isDictationLive(input.phase);
    case "toggleAction":
      return dictationToggleAction(input.phase);
    case "stopControl":
      return dictationStopControl(input.phase);
    case "transition":
      return nextDictationPhase(input.phase, input.event);
    case "commitText":
      return dictationCommitText(input.transcript, input.cancelled) ?? null;
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

describe("dictation model shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/dictation-model.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(evaluate(testCase.operation, testCase.input)).toEqual(testCase.expected);
    });
  }
});
