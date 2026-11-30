/**
 * Pure dictation state and transcript helpers. No DOM, no React: this file is the
 * portable contract for a future Rust/Dioxus port of voice input.
 */

export type DictationPhase =
  | "unavailable"
  | "idle"
  | "requesting"
  | "listening"
  | "finishing"
  | "error";

export type DictationSupport = {
  /** `SpeechRecognition` (or the `webkit` prefixed constructor) exists. */
  recognition: boolean;
  /** `navigator.mediaDevices.getUserMedia` exists (drives the voice level). */
  microphone: boolean;
  /** Host policy veto, e.g. a desktop shell that does not declare microphone access. */
  hostBlockedReason?: DictationTextKey | undefined;
};

/** Copy keys of the app shell catalog (`shared/shell-text.ts`); the UI resolves them per locale. */
export type DictationTextKey =
  | "dictation.dictate"
  | "dictation.stop"
  | "dictation.stopAndInsert"
  | "dictation.stopShort"
  | "dictation.cancel"
  | "dictation.panel"
  | "dictation.placeholder"
  | "dictation.status.requesting"
  | "dictation.status.listening"
  | "dictation.status.finishing"
  | "dictation.status.error"
  | "dictation.status.unavailable"
  | "dictation.unavailable.noRecognition"
  | "dictation.unavailable.macShell"
  | "dictation.error.notAllowed"
  | "dictation.error.serviceNotAllowed"
  | "dictation.error.audioCapture"
  | "dictation.error.network"
  | "dictation.error.language"
  | "dictation.error.stopped"
  | "dictation.error.startFailed";

export type DictationMessage = { key: DictationTextKey; vars?: { code: string } };

export type DictationAvailability =
  | { available: true }
  | { available: false; reason: DictationTextKey };

export const DICTATION_UNSUPPORTED_REASON: DictationTextKey = "dictation.unavailable.noRecognition";

export function resolveDictationAvailability(support: DictationSupport): DictationAvailability {
  if (support.hostBlockedReason) return { available: false, reason: support.hostBlockedReason };
  if (!support.recognition) return { available: false, reason: DICTATION_UNSUPPORTED_REASON };
  return { available: true };
}

export function splitTranscriptWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** Committed (final) text followed by the still-changing interim guess. */
export function mergeTranscript(finalText: string, interimText: string): string {
  return [finalText.trim(), interimText.trim()].filter(Boolean).join(" ");
}

/**
 * Text to insert at the caret so dictation reads as a continuation of the draft:
 * a separating space unless the draft is empty or already ends in whitespace.
 */
export function dictationInsertion(draftBeforeCaret: string, dictated: string): string {
  const text = dictated.trim().replace(/\s+/g, " ");
  if (!text) return "";
  if (draftBeforeCaret.length === 0 || /\s$/.test(draftBeforeCaret)) return text;
  return ` ${text}`;
}

/** Length of the shared word prefix; words after it are new and animate in. */
export function sharedWordPrefix(previous: readonly string[], next: readonly string[]): number {
  let index = 0;
  while (index < previous.length && index < next.length && previous[index] === next[index]) {
    index += 1;
  }
  return index;
}

export function formatDictationClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${rest < 10 ? "0" : ""}${rest}`;
}

/** Fast attack, slow release, so the mound heaves with speech and settles in pauses. */
export function smoothLevel(previous: number, target: number, dtSeconds: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(target) ? target : 0));
  const rate = clamped > previous ? 18 : 3.2;
  const t = 1 - Math.exp(-rate * Math.max(0, dtSeconds));
  return previous + (clamped - previous) * t;
}

/** RMS of time-domain samples (0-255, centred on 128) mapped to a perceptual 0..1 level. */
export function levelFromTimeDomain(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = ((samples[index] ?? 128) - 128) / 128;
    sum += value * value;
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, Math.max(0, (rms - 0.01) * 6));
}

const ERROR_KEYS: Record<string, DictationTextKey> = {
  "not-allowed": "dictation.error.notAllowed",
  "service-not-allowed": "dictation.error.serviceNotAllowed",
  "audio-capture": "dictation.error.audioCapture",
  network: "dictation.error.network",
  "language-not-supported": "dictation.error.language",
};

export function dictationErrorMessage(code: string): DictationMessage {
  const key = ERROR_KEYS[code];
  return key ? { key } : { key: "dictation.error.stopped", vars: { code } };
}

/** Recognition codes that only mean "nothing was heard"; they end the session quietly. */
export function isBenignDictationError(code: string): boolean {
  return code === "no-speech" || code === "aborted";
}

export function dictationStatusLabel(phase: DictationPhase): DictationTextKey | undefined {
  switch (phase) {
    case "requesting":
      return "dictation.status.requesting";
    case "listening":
      return "dictation.status.listening";
    case "finishing":
      return "dictation.status.finishing";
    case "error":
      return "dictation.status.error";
    case "unavailable":
      return "dictation.status.unavailable";
    default:
      return undefined;
  }
}
