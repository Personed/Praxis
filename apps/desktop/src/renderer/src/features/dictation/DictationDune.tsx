import { Cancel01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useReducedMotion } from "motion/react";
import { type MutableRefObject, useEffect, useRef } from "react";
import { useShellText } from "../../lib/shellText";
import {
  type DictationMessage,
  type DictationPhase,
  dictationStatusLabel,
  formatDictationClock,
  sharedWordPrefix,
  smoothLevel,
} from "./dictationModel";
import { dictationStopControl } from "./dictationSessionModel";
import "./DictationDune.css";

export type DictationDuneProps = {
  phase: DictationPhase;
  words: readonly string[];
  /** Live 0..1 voice level; read every frame so speech never re-renders React. */
  levelRef: MutableRefObject<number>;
  seconds: number;
  error?: DictationMessage | undefined;
  placeholder?: string;
  onStop(): void;
  onCancel(): void;
};

type Grain = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  bend: number;
  born: number;
  life: number;
};

const CELL = 5;
const GRAINS_PER_WORD = 14;

/**
 * Voice-input panel: a field of dots heaped into a dune that heaves with the voice
 * level, with grains blown from the crest into each newly recognised word.
 * Visual reference: "Dictation Dune" (Louis Studios); this is an original
 * implementation on the app's tokens, not a copy of that source.
 */
export function DictationDune({
  phase,
  words,
  levelRef,
  seconds,
  error,
  placeholder,
  onStop,
  onCancel,
}: DictationDuneProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const transcriptRef = useRef<HTMLParagraphElement>(null);
  const spawnRef = useRef(0);
  const previousWords = useRef<readonly string[]>([]);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    const added = words.length - sharedWordPrefix(previousWords.current, words);
    previousWords.current = words;
    if (added > 0) spawnRef.current += added;
  }, [words]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const context = ctx;
    const grains: Grain[] = [];
    let width = 0;
    let height = 0;
    let dpr = 1;
    let level = 0;
    let last = performance.now();
    let frame = 0;
    let ready = false;

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      // Resizing clears the bitmap; a reduced-motion dune is painted once, so repaint it.
      if (ready && reduceMotion) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
      }
    };
    resize();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    observer?.observe(canvas);

    const crest = () => ({ x: width / 2, y: height - height * (0.12 + 0.5 * level) });

    const spawn = (now: number) => {
      const target = transcriptRef.current?.lastElementChild;
      const box = target?.getBoundingClientRect();
      const origin = canvas.getBoundingClientRect();
      const from = crest();
      const tx = box ? box.left + box.width / 2 - origin.left : width / 2;
      const ty = box ? box.top + box.height / 2 - origin.top : height * 0.3;
      for (let index = 0; index < GRAINS_PER_WORD; index += 1) {
        grains.push({
          x0: from.x + (Math.random() - 0.5) * width * 0.12,
          y0: from.y + Math.random() * 6,
          x1: tx + (Math.random() - 0.5) * (box?.width ?? 24),
          y1: ty + (Math.random() - 0.5) * 6,
          bend: (Math.random() - 0.5) * 60,
          born: now + index * 18,
          life: 520 + Math.random() * 320,
        });
      }
    };

    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const current = phaseRef.current;
      const live = current === "listening";
      const target = live ? levelRef.current : current === "finishing" ? 0.08 : 0;
      level = reduceMotion ? 0.18 : smoothLevel(level, target, dt);
      const t = reduceMotion ? 0 : now / 1000;
      const ink = getComputedStyle(canvas).color;

      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = ink;

      const columns = Math.floor(width / CELL);
      const rows = Math.floor(height / CELL);
      const breathe = reduceMotion ? 0 : 0.025 * Math.sin(t * 1.7);
      for (let column = 0; column <= columns; column += 1) {
        const x = column * CELL;
        const u = (x - width / 2) / (width / 2);
        const envelope = Math.exp(-u * u * 3.4);
        const ripple = 0.86 + 0.1 * Math.sin(u * 8 + t * 1.4) + 0.06 * Math.sin(u * 21 - t * 2.3);
        const ridge = (0.1 + breathe + 0.52 * level) * envelope * ripple;
        const filled = Math.min(rows, Math.round(ridge * rows));
        for (let row = 0; row < filled; row += 1) {
          const depth = row / Math.max(1, filled);
          const crestDot = row === filled - 1;
          context.globalAlpha = (crestDot ? 0.95 : 0.18 + 0.5 * depth) * (0.35 + 0.65 * envelope);
          const size = crestDot ? 2 : 1.4;
          context.fillRect(x, height - (row + 1) * CELL, size, size);
        }
      }

      if (!reduceMotion) {
        while (spawnRef.current > 0) {
          spawnRef.current -= 1;
          spawn(now);
        }
        for (let index = grains.length - 1; index >= 0; index -= 1) {
          const grain = grains[index];
          if (!grain) continue;
          const progress = (now - grain.born) / grain.life;
          if (progress >= 1) {
            grains.splice(index, 1);
            continue;
          }
          if (progress < 0) continue;
          const eased = 1 - (1 - progress) ** 3;
          const cx = (grain.x0 + grain.x1) / 2 + grain.bend;
          const cy = Math.min(grain.y0, grain.y1) - 18;
          const inv = 1 - eased;
          const x = inv * inv * grain.x0 + 2 * inv * eased * cx + eased * eased * grain.x1;
          const y = inv * inv * grain.y0 + 2 * inv * eased * cy + eased * eased * grain.y1;
          context.globalAlpha = 0.85 * (1 - progress);
          context.fillRect(x, y, 1.6, 1.6);
        }
      } else {
        spawnRef.current = 0;
      }
      context.globalAlpha = 1;
      if (!reduceMotion) frame = requestAnimationFrame(draw);
    };

    ready = true;
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [levelRef, reduceMotion]);

  const t = useShellText();
  const statusKey = dictationStatusLabel(phase);
  const status = error ? t(error.key, error.vars) : statusKey ? t(statusKey) : "";
  const stopControl = dictationStopControl(phase);

  return (
    <section
      aria-label={t("dictation.panel")}
      className="dictation-dune"
      data-phase={phase}
      data-reduced-motion={reduceMotion ? "" : undefined}
      data-testid="dictation-dune"
      ref={rootRef}
    >
      <canvas aria-hidden className="dictation-dune__canvas" ref={canvasRef} />
      <p aria-live="polite" className="dictation-dune__transcript" ref={transcriptRef}>
        {words.length > 0
          ? words.map((word, index) => (
              // Index + text: a revised interim word re-animates, a stable one does not.
              // biome-ignore lint/suspicious/noArrayIndexKey: words repeat; position is the identity.
              <span aria-hidden className="dictation-dune__word" key={`${index}:${word}`}>
                {word}
              </span>
            ))
          : null}
        {words.length > 0 ? <span className="sr-only">{words.join(" ")}</span> : null}
        {words.length === 0 ? (
          <span className="dictation-dune__placeholder">
            {phase === "error" ? "" : (placeholder ?? t("dictation.placeholder"))}
          </span>
        ) : null}
      </p>
      <div className="dictation-dune__bar">
        <span aria-hidden className="dictation-dune__dot" />
        <span className="dictation-dune__status" data-error={error ? "" : undefined} role="status">
          {status}
        </span>
        <span className="dictation-dune__clock">{formatDictationClock(seconds)}</span>
        <span className="dictation-dune__spacer" />
        <button
          aria-label={t("dictation.cancel")}
          className="dictation-dune__action"
          onClick={onCancel}
          onMouseDown={(event) => event.preventDefault()}
          title={t("dictation.cancel")}
          type="button"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={2.2} />
        </button>
        {stopControl !== "hidden" ? (
          <button
            aria-label={t("dictation.stopAndInsert")}
            className="dictation-dune__action dictation-dune__action--primary"
            disabled={stopControl === "disabled"}
            onClick={onStop}
            onMouseDown={(event) => event.preventDefault()}
            title={t("dictation.stopShort")}
            type="button"
          >
            <HugeiconsIcon icon={Tick02Icon} size={13} strokeWidth={2.4} />
          </button>
        ) : null}
      </div>
    </section>
  );
}
