/**
 * Browser adapter for dictation: Web Speech recognition for text and an
 * AnalyserNode on the microphone stream for the voice level. All platform access
 * lives here so the UI and the pure model stay host-agnostic.
 */
import {
  type DictationMessage,
  type DictationSupport,
  type DictationTextKey,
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
 * A macOS bundle without `NSMicrophoneUsageDescription` is terminated when the webview
 * touches the microphone. The shell declares it (Info.plist + audio-input entitlement),
 * so dictation runs there unless the host explicitly vetoes it (`hostVetoesMicrophone`).
 */
export const MAC_SHELL_BLOCKED_REASON: DictationTextKey = "dictation.unavailable.macShell";

/**
 * Host veto: a shell build without the microphone declaration injects
 * `window.__MODUS_ENV__.capabilities.microphone = false`.
 */
export function hostVetoesMicrophone(win: DictationWindow | undefined): boolean {
  const env = (win as unknown as { __MODUS_ENV__?: { capabilities?: { microphone?: unknown } } })
    ?.__MODUS_ENV__;
  return env?.capabilities?.microphone === false;
}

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
    hostBlockedReason:
      isTauri && isMac && hostVetoesMicrophone(win) ? MAC_SHELL_BLOCKED_REASON : undefined,
  };
}

export type DictationSessionHandlers = {
  onTranscript(finalText: string, interimText: string): void;
  onLevel(level: number): void;
  onError(message: DictationMessage): void;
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
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  const recognition = new Ctor();
  const finish = () => {
    if (ended) return;
    ended = true;
    if (finishTimer) clearTimeout(finishTimer);
    meter?.stop();
    handlers.onLevel(0);
    handlers.onEnd();
  };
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
  recognition.onend = finish;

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
      if (ended) return;
      try {
        recognition.stop();
      } catch {
        finish();
        return;
      }
      // WKWebView can swallow `end` after stop() when recognition was already
      // denied or no audio device exists. Do not leave the composer in the
      // disabled "finishing" state forever; abort and finish locally instead.
      finishTimer = setTimeout(() => {
        if (!ended) {
          try {
            recognition.abort();
          } catch {
            // The local finish below is authoritative even when abort throws.
          }
          finish();
        }
      }, 1800);
    },
    abort: () => {
      if (ended) return;
      if (finishTimer) clearTimeout(finishTimer);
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
