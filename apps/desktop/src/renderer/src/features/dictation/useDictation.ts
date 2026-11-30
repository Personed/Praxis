import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type DictationAvailability,
  type DictationMessage,
  type DictationPhase,
  type DictationSupport,
  mergeTranscript,
  resolveDictationAvailability,
  splitTranscriptWords,
} from "./dictationModel";
import {
  type DictationSession,
  detectDictationSupport,
  startDictationSession,
} from "./speechRecognitionAdapter";

export type UseDictationOptions = {
  /** Called once per session with the full transcript when the user stops (never on cancel). */
  onCommit(text: string): void;
  lang?: string;
  /** Test seam; defaults to probing `window`. */
  support?: DictationSupport;
  /** Test seam; defaults to the Web Speech adapter. */
  startSession?: typeof startDictationSession;
};

export type DictationController = {
  phase: DictationPhase;
  availability: DictationAvailability;
  words: string[];
  seconds: number;
  error: DictationMessage | undefined;
  /** Live 0..1 voice level, read by the animation every frame without re-rendering. */
  levelRef: MutableRefObject<number>;
  start(): void;
  stop(): void;
  cancel(): void;
  toggle(): void;
};

export function useDictation(options: UseDictationOptions): DictationController {
  const { lang, support, startSession = startDictationSession } = options;
  const availability = useMemo(
    () => resolveDictationAvailability(support ?? detectDictationSupport()),
    [support],
  );
  const [phase, setPhase] = useState<DictationPhase>(
    availability.available ? "idle" : "unavailable",
  );
  const [transcript, setTranscript] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<DictationMessage>();
  const levelRef = useRef(0);
  const sessionRef = useRef<DictationSession | undefined>(undefined);
  const transcriptRef = useRef("");
  const errorRef = useRef<DictationMessage | undefined>(undefined);
  const cancelledRef = useRef(false);
  const startedAtRef = useRef(0);
  const onCommitRef = useRef(options.onCommit);
  onCommitRef.current = options.onCommit;

  useEffect(() => {
    setPhase((current) => {
      if (!availability.available) return "unavailable";
      return current === "unavailable" ? "idle" : current;
    });
  }, [availability.available]);

  const live = phase === "listening" || phase === "finishing" || phase === "requesting";

  useEffect(() => {
    if (phase !== "listening") return;
    const timer = window.setInterval(
      () => setSeconds((Date.now() - startedAtRef.current) / 1000),
      250,
    );
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => () => sessionRef.current?.abort(), []);

  const start = useCallback(() => {
    if (!availability.available || sessionRef.current) return;
    cancelledRef.current = false;
    transcriptRef.current = "";
    errorRef.current = undefined;
    levelRef.current = 0;
    setTranscript("");
    startedAtRef.current = Date.now();
    setSeconds(0);
    setError(undefined);
    setPhase("listening");
    try {
      sessionRef.current = startSession(
        {
          onTranscript: (finalText, interimText) => {
            transcriptRef.current = mergeTranscript(finalText, interimText);
            setTranscript(transcriptRef.current);
          },
          onLevel: (level) => {
            levelRef.current = level;
          },
          onError: (message) => {
            errorRef.current = message;
            setError(message);
          },
          onEnd: () => {
            sessionRef.current = undefined;
            levelRef.current = 0;
            const text = transcriptRef.current.trim();
            if (!cancelledRef.current && text) onCommitRef.current(text);
            transcriptRef.current = "";
            setTranscript("");
            setPhase((current) =>
              errorRef.current && current !== "finishing" ? "error" : "idle",
            );
          },
        },
        lang ? { lang } : {},
      );
    } catch {
      sessionRef.current = undefined;
      const message: DictationMessage = { key: "dictation.error.startFailed" };
      errorRef.current = message;
      setError(message);
      setPhase("error");
    }
  }, [availability.available, lang, startSession]);

  const stop = useCallback(() => {
    if (!sessionRef.current) return;
    setPhase("finishing");
    sessionRef.current.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    const session = sessionRef.current;
    sessionRef.current = undefined;
    session?.abort();
    levelRef.current = 0;
    transcriptRef.current = "";
    setTranscript("");
    setError(undefined);
    errorRef.current = undefined;
    setPhase(availability.available ? "idle" : "unavailable");
  }, [availability.available]);

  const toggle = useCallback(() => {
    if (live) stop();
    else start();
  }, [live, start, stop]);

  const words = useMemo(() => splitTranscriptWords(transcript), [transcript]);

  return { phase, availability, words, seconds, error, levelRef, start, stop, cancel, toggle };
}
