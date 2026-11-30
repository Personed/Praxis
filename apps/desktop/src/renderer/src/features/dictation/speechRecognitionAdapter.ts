/**
 * Browser adapter for dictation: Web Speech recognition for text and an
 * AnalyserNode on the microphone stream for the voice level. All platform access
 * lives here so the UI and the pure model stay host-agnostic.
 */
import {
  type DictationSupport,
  dictationErrorMessage,
  isBenignDictationError,
  levelFromTimeDomain,
} from "./dictationModel";

type RecognitionAlternative = { transcript: string };
type RecognitionResult = {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternative;
};
type RecognitionEvent = {
  resultIndex: number;
  results: { length: number; [index: number]: RecognitionResult };
};
type RecognitionErrorEvent = { error: string };

export type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type RecognitionCtor = new () => SpeechRecognitionLike;

type DictationWindow = Window & {
  SpeechRecognition?: RecognitionCtor;
  webkitSpeechRecognition?: RecognitionCtor;
  AudioContext?: typeof AudioContext;
  __TAURI_INTERNALS__?: unknown;
};

/**
 * The Tauri shell on macOS runs WKWebView without an `NSMicrophoneUsageDescription`
 * entry, and touching the microphone there terminates the process. Until the shell
 * declares it, dictation stays off on that host.
 */
export const MAC_SHELL_BLOCKED_REASON =
  "Dictation is unavailable: the desktop shell does not declare microphone access on macOS yet.";

export function recognitionConstructor(
  win: DictationWindow | undefined,
): RecognitionCtor | undefined {
  return win?.SpeechRecognition ?? win?.webkitSpeechRecognition;
}

export function detectDictationSupport(
  win: DictationWindow | undefined = typeof window === "undefined" ? undefined : window,
): DictationSupport {
  const nav = win?.navigator;
  const isTauri = Boolean(win && "__TAURI_INTERNALS__" in win);
  const isMac = /Mac/i.test(nav?.platform ?? "") || /Mac OS X/i.test(nav?.userAgent ?? "");
  return {
    recognition: recognitionConstructor(win) !== undefined,
    microphone: typeof nav?.mediaDevices?.getUserMedia === "function",
    hostBlockedReason: isTauri && isMac ? MAC_SHELL_BLOCKED_REASON : undefined,
  };
}

export type DictationSessionHandlers = {
  onTranscript(finalText: string, interimText: string): void;
  onLevel(level: number): void;
  onError(message: string): void;
  /** Recognition ended (after stop, abort, silence or an error). */
  onEnd(): void;
};

export type DictationSession = {
  /** Finish: recognition flushes its last final result, then `onEnd` fires. */
  stop(): void;
  /** Drop everything immediately. */
  abort(): void;
};

export function startDictationSession(
  handlers: DictationSessionHandlers,
  options: { lang?: string; win?: DictationWindow } = {},
): DictationSession {
  const win = options.win ?? (window as DictationWindow);
  const Ctor = recognitionConstructor(win);
  if (!Ctor) throw new Error("Speech recognition is not available.");

  let ended = false;
  let finalText = "";
  let meter: { stop(): void } | undefined;
  const recognition = new Ctor();
  recognition.lang = options.lang ?? win.navigator.language ?? "en-US";
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = (event) => {
    let interim = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const transcript = result?.[0]?.transcript ?? "";
      if (result?.isFinal) finalText = `${finalText} ${transcript}`.trim();
      else interim = `${interim} ${transcript}`.trim();
    }
    handlers.onTranscript(finalText, interim);
  };
  recognition.onerror = (event) => {
    if (!isBenignDictationError(event.error)) handlers.onError(dictationErrorMessage(event.error));
  };
  recognition.onend = () => {
    if (ended) return;
    ended = true;
    meter?.stop();
    handlers.onLevel(0);
    handlers.onEnd();
  };

  recognition.start();
  void startLevelMeter(win, handlers.onLevel).then(
    (started) => {
      if (ended) started?.stop();
      else meter = started;
    },
    () => {
      // Level metering is cosmetic; recognition keeps working without it.
    },
  );

  return {
    stop: () => {
      if (!ended) recognition.stop();
    },
    abort: () => {
      if (ended) return;
      recognition.onresult = null;
      recognition.abort();
    },
  };
}

async function startLevelMeter(
  win: DictationWindow,
  onLevel: (level: number) => void,
): Promise<{ stop(): void } | undefined> {
  const getUserMedia = win.navigator.mediaDevices?.getUserMedia?.bind(win.navigator.mediaDevices);
  const AudioCtx = win.AudioContext;
  if (!getUserMedia || !AudioCtx) return undefined;
  const stream = await getUserMedia({ audio: true });
  const context = new AudioCtx();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let frame = 0;
  const tick = () => {
    analyser.getByteTimeDomainData(samples);
    onLevel(levelFromTimeDomain(samples));
    frame = win.requestAnimationFrame(tick);
  };
  frame = win.requestAnimationFrame(tick);
  return {
    stop: () => {
      win.cancelAnimationFrame(frame);
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => {});
    },
  };
}
