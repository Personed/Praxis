/**
 * Pure phase transitions of a dictation session. `useDictation` owns the recognition
 * session, refs and timers; this file only decides the next phase and the committed text,
 * so a Rust/Dioxus host can drive the same machine.
 */
import type { DictationPhase } from "./dictationModel";

export type DictationEvent =
  /** Recognition was asked to start (the hook already checked availability and no live session). */
  | { type: "start" }
  /** Constructing or starting the recognition session threw. */
  | { type: "startFailed" }
  /** The user asked to stop and insert; only sent while a session exists. */
  | { type: "stop" }
  /** The user discarded the session. */
  | { type: "cancel"; available: boolean }
  /** Recognition ended; `hasError` is whether a non-benign error was reported during the session. */
  | { type: "end"; hasError: boolean }
  /** Host availability changed. */
  | { type: "availability"; available: boolean };

export function initialDictationPhase(available: boolean): DictationPhase {
  return available ? "idle" : "unavailable";
}

/** A session is open (or opening) and the toolbar pill shows the recording clock. */
export function isDictationLive(phase: DictationPhase): boolean {
  return phase === "listening" || phase === "finishing" || phase === "requesting";
}

export function dictationToggleAction(phase: DictationPhase): "start" | "stop" {
  return isDictationLive(phase) ? "stop" : "start";
}

export function nextDictationPhase(current: DictationPhase, event: DictationEvent): DictationPhase {
  switch (event.type) {
    case "start":
      return "listening";
    case "startFailed":
      return "error";
    case "stop":
      return "finishing";
    case "cancel":
      return initialDictationPhase(event.available);
    case "end":
      // A user stop (`finishing`) always settles to idle even if recognition reported an error.
      return event.hasError && current !== "finishing" ? "error" : "idle";
    case "availability":
      if (!event.available) return "unavailable";
      return current === "unavailable" ? "idle" : current;
  }
}

/** Text handed to `onCommit` when recognition ends; never on cancel or for blank transcripts. */
export function dictationCommitText(transcript: string, cancelled: boolean): string | undefined {
  const text = transcript.trim();
  return !cancelled && text ? text : undefined;
}

/** Stop-and-insert control of the dune bar: shown while listening, disabled while finishing. */
export function dictationStopControl(phase: DictationPhase): "hidden" | "enabled" | "disabled" {
  if (phase === "listening") return "enabled";
  if (phase === "finishing") return "disabled";
  return "hidden";
}
