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
  dictationCommitText,
  initialDictationPhase,
  isDictationLive,
  nextDictationPhase,
} from "./dictationSessionModel";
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
  const [phase, setPhase] = useState<DictationPhase>(() =>
    initialDictationPhase(availability.available),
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
    setPhase((current) =>
      nextDictationPhase(current, { type: "availability", available: availability.available }),
    );
  }, [availability.available]);

  const live = isDictationLive(phase);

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
    setPhase((current) => nextDictationPhase(current, { type: "start" }));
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
            const text = dictationCommitText(transcriptRef.current, cancelledRef.current);
            if (text) onCommitRef.current(text);
            transcriptRef.current = "";
            setTranscript("");
            const hasError = Boolean(errorRef.current);
            setPhase((current) => nextDictationPhase(current, { type: "end", hasError }));
          },
        },
        lang ? { lang } : {},
      );
    } catch {
      sessionRef.current = undefined;
      const message: DictationMessage = { key: "dictation.error.startFailed" };
      errorRef.current = message;
      setError(message);
      setPhase((current) => nextDictationPhase(current, { type: "startFailed" }));
    }
  }, [availability.available, lang, startSession]);

  const stop = useCallback(() => {
    if (!sessionRef.current) return;
    setPhase((current) => nextDictationPhase(current, { type: "stop" }));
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
    setPhase((current) =>
      nextDictationPhase(current, { type: "cancel", available: availability.available }),
    );
  }, [availability.available]);

  const toggle = useCallback(() => {
    if (live) stop();
    else start();
  }, [live, start, stop]);

  const words = useMemo(() => splitTranscriptWords(transcript), [transcript]);

  return { phase, availability, words, seconds, error, levelRef, start, stop, cancel, toggle };
}
