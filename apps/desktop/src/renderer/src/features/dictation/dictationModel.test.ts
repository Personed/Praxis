import { describe, expect, it } from "vitest";
import {
  DICTATION_UNSUPPORTED_REASON,
  dictationErrorMessage,
  dictationInsertion,
  formatDictationClock,
  isBenignDictationError,
  levelFromTimeDomain,
  mergeTranscript,
  resolveDictationAvailability,
  sharedWordPrefix,
  smoothLevel,
  splitTranscriptWords,
} from "./dictationModel";

describe("dictationModel", () => {
  it("is unavailable without recognition, and host vetoes win", () => {
    expect(resolveDictationAvailability({ recognition: false, microphone: true })).toEqual({
      available: false,
      reason: DICTATION_UNSUPPORTED_REASON,
    });
    expect(
      resolveDictationAvailability({
        recognition: true,
        microphone: true,
        hostBlockedReason: "dictation.unavailable.macShell",
      }),
    ).toEqual({ available: false, reason: "dictation.unavailable.macShell" });
    expect(resolveDictationAvailability({ recognition: true, microphone: false })).toEqual({
      available: true,
    });
  });

  it("merges final and interim text", () => {
    expect(mergeTranscript(" hello ", " wor")).toBe("hello wor");
    expect(mergeTranscript("", "")).toBe("");
    expect(splitTranscriptWords("  a  b c ")).toEqual(["a", "b", "c"]);
  });

  it("separates dictated text from the draft with one space", () => {
    expect(dictationInsertion("", " hi  there ")).toBe("hi there");
    expect(dictationInsertion("fix", "the bug")).toBe(" the bug");
    expect(dictationInsertion("fix ", "the bug")).toBe("the bug");
    expect(dictationInsertion("fix", "   ")).toBe("");
  });

  it("finds the stable word prefix", () => {
    expect(sharedWordPrefix(["a", "b"], ["a", "b", "c"])).toBe(2);
    expect(sharedWordPrefix(["a", "x"], ["a", "b"])).toBe(1);
    expect(sharedWordPrefix([], ["a"])).toBe(0);
  });

  it("formats the clock", () => {
    expect(formatDictationClock(0)).toBe("0:00");
    expect(formatDictationClock(9.7)).toBe("0:09");
    expect(formatDictationClock(75)).toBe("1:15");
  });

  it("smooths level with fast attack and slow release, clamped", () => {
    const up = smoothLevel(0, 1, 0.05);
    const down = smoothLevel(1, 0, 0.05);
    expect(up).toBeGreaterThan(1 - down);
    expect(smoothLevel(0, 5, 10)).toBeCloseTo(1);
    expect(smoothLevel(0.5, Number.NaN, 10)).toBeCloseTo(0);
  });

  it("maps silence to zero and loud audio to a high level", () => {
    expect(levelFromTimeDomain(new Uint8Array(64).fill(128))).toBe(0);
    const loud = Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 255 : 0));
    expect(levelFromTimeDomain(loud)).toBe(1);
    expect(levelFromTimeDomain([])).toBe(0);
  });

  it("explains recognition errors", () => {
    expect(dictationErrorMessage("not-allowed")).toEqual({ key: "dictation.error.notAllowed" });
    expect(dictationErrorMessage("weird")).toEqual({
      key: "dictation.error.stopped",
      vars: { code: "weird" },
    });
    expect(isBenignDictationError("no-speech")).toBe(true);
    expect(isBenignDictationError("network")).toBe(false);
  });
});
