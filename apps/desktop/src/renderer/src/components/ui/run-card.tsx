"use client";
// Run Card by Louis Studios.
// 330 more hand-made React components at https://studios.lou15.com/?ref=21st-code
import * as React from "react";

/*
  Run Card, Louis Studios.

  A light card that shows one agent run while it happens. It rests as a single pill ("Ready to start",
  0:00). When the run starts the pill becomes the header of a card: a spinner, the current step's title
  and a running timer, and the card unfolds downward on a spring to show Pause and Stop. Each finished
  step slides out from under the header into the log below with its own icon and how long it took,
  while the next title blurs in letter by letter. When the agent needs permission the header turns a
  soft orange and asks, and the buttons morph into Allow and Not now. At the end the header turns green
  with a check, the last step joins the log and the buttons become Review and Run again.

  One rAF loop drives every spring, tween, the spinner and the timer. It pauses offscreen and in hidden
  tabs, settles instantly under prefers-reduced-motion, and the whole card scales with its container.
*/

/** Names of the small line icons the card draws itself. */
export type RunCardIconName =
  | "package"
  | "file"
  | "lock"
  | "flask"
  | "globe"
  | "search"
  | "pencil"
  | "terminal"
  | "folder"
  | "cloud"
  | "chat"
  | "spark"
  | "none";

/** Where one step stands. */
export type RunCardStepState = "pending" | "running" | "done" | "skipped" | "failed" | "blocked";

/** One step of the run. */
export interface RunCardStep {
  /** Stable id, used by `current` and by the callbacks. */
  id: string;
  /** Title shown in the header while it runs and in the log once it is finished. */
  title: string;
  /** Line icon shown beside the step in the log. */
  icon?: RunCardIconName | undefined;
  /** Where the step stands (controlled mode). Done, skipped and failed steps are listed in the log. */
  state?: RunCardStepState | undefined;
  /** Seconds the step took (shown in the log). In the demo run it is how long the step runs. */
  duration?: number | undefined;
  /** Demo run only: a question the run asks before this step can finish, for example "Write to package.json?". */
  ask?: string | undefined;
}

/** Where the whole run stands. */
export type RunCardStatus = "idle" | "running" | "paused" | "asking" | "finished" | "stopped";

/** Every visible word on the card. */
export interface RunCardLabels {
  /** Header text before the run starts. */
  idle?: string;
  /** First half of the header text when the run is finished; the `result` follows it. */
  finished?: string;
  /** First half of the header text after Stop. */
  stopped?: string;
  /** Pause button text. */
  pause?: string;
  /** Resume button text, shown while paused. */
  resume?: string;
  /** Stop button text. */
  stop?: string;
  /** Allow button text, shown while the run asks for permission. */
  allow?: string;
  /** Deny button text, shown while the run asks for permission. */
  deny?: string;
  /** Review button text, shown when the run is finished. */
  review?: string;
  /** Run again button text, shown when the run is finished or stopped. */
  rerun?: string;
  /** Text in the duration column of a skipped step. */
  skipped?: string;
}

export interface RunCardProps {
  /** The steps of the run, in order: id, title, icon, state, duration (and `ask` for the demo run). */
  steps?: RunCardStep[];
  /** Controlled status. Give it to drive the card from a real run; leave it out to let the card play `steps` by itself. */
  status?: RunCardStatus;
  /** Controlled id of the step that is running now. Defaults to the first step whose state is "running". */
  current?: string | undefined;
  /** Controlled pending question, for example "Write to package.json?". While set, the header asks and the buttons become Allow and Not now. */
  ask?: string | null | undefined;
  /** Controlled elapsed time in seconds. Leave it out and the card counts by itself while the run is running or asking. */
  elapsed?: number | undefined;
  /** Show run action buttons. Set false for read-only activity projections. Defaults to true. */
  controls?: boolean;
  /** At a numeric size, reserve the maximum expanded height so surrounding content does not shift. Defaults to true. */
  reserveHeight?: boolean;
  /** Short result shown after the finished label, for example "build ready". */
  result?: string;
  /** Uncontrolled only: starts the sample run by itself and plays it again after it finishes. The first touch hands it to you: questions then wait for your answer. Defaults to true. */
  autoPlay?: boolean;
  /** Uncontrolled only: after a finished run, starts the run again while nobody has touched it. Defaults to true. */
  loop?: boolean;
  /** Most finished steps shown in the log; older ones blur away as new ones arrive. */
  maxRows?: number;
  /** Every visible word on the card. */
  labels?: RunCardLabels;
  /** "fit" scales the card to its container (the root then fills it, at least 360 px tall). A number draws it at that scale, 1 being a 260 px wide card. */
  size?: number | "fit";
  /** Accessible name of the whole card. */
  title?: string;
  /** Called when the pill is pressed to start a run that is not playing by itself. */
  onStart?: () => void;
  /** Called with the running step's id when Pause is pressed. */
  onPause?: (stepId: string | null) => void;
  /** Called with the running step's id when Resume is pressed. */
  onResume?: (stepId: string | null) => void;
  /** Called with the running step's id when Stop is pressed. */
  onStop?: (stepId: string | null) => void;
  /** Called with the step id and the question when Allow is pressed. */
  onAllow?: (stepId: string | null, question: string) => void;
  /** Called with the step id and the question when Not now is pressed. The demo run skips that step. */
  onDeny?: (stepId: string | null, question: string) => void;
  /** Called when Review is pressed on a finished or stopped run. */
  onReview?: () => void;
  /** Called when Run again is pressed. */
  onRerun?: () => void;
  /** Called whenever the shown status changes (demo or controlled). */
  onStatusChange?: (status: RunCardStatus) => void;
  /** Card fill. */
  background?: string;
  /** Hairline around the card. */
  border?: string;
  /** Header fill while running. */
  surface?: string;
  /** Header fill of the waiting pill and of a stopped run. */
  idleSurface?: string;
  /** Main text colour: titles, log rows, button labels. */
  color?: string;
  /** Timer, durations and the waiting label. */
  muted?: string;
  /** Step icons in the log and the spinner track. */
  iconColor?: string;
  /** Fill of the primary buttons (Allow, Review). */
  accent?: string;
  /** Text on the primary buttons. */
  accentText?: string;
  /** Fill of the plain buttons (Pause, Not now, Run again). */
  secondary?: string;
  /** Text and icon colour of the Stop button. */
  danger?: string;
  /** Fill of the Stop button. */
  dangerSurface?: string;
  /** Header fill while the run asks for permission. */
  askSurface?: string;
  /** Question mark icon colour while asking. */
  askColor?: string;
  /** Header fill when the run is finished. */
  success?: string;
  /** Text and check colour on the finished header. */
  successText?: string;
  /** Font stack for all text. */
  font?: string;
  /** Extra class on the root element. */
  className?: string;
  /** Extra inline style on the root element. */
  style?: React.CSSProperties;
}

const SAMPLE_STEPS: RunCardStep[] = [
  { id: "scan", title: "Scanning 9 packages", icon: "package", duration: 1.5 },
  { id: "config", title: "Reading the build settings", icon: "file", duration: 1.2 },
  {
    id: "lock",
    title: "Updating the lockfile",
    icon: "lock",
    duration: 3.2,
    ask: "Write to package.json?",
  },
  { id: "tests", title: "Running the test suite", icon: "flask", duration: 1.1 },
  { id: "routes", title: "Checking 18 routes", icon: "globe", duration: 1.1 },
];

const DEFAULT_LABELS: Required<RunCardLabels> = {
  idle: "Ready to start",
  finished: "Finished",
  stopped: "Stopped",
  pause: "Pause",
  resume: "Resume",
  stop: "Stop",
  allow: "Allow",
  deny: "Not now",
  review: "Review",
  rerun: "Run again",
  skipped: "skipped",
};

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif';

/* ---------- geometry, in card units (1 unit = 1 px at size 1; the card is 260 wide) ---------- */
const CARD_W = 260;
const HEAD_H = 31;
const PAD_IDLE = 4.5;
const PAD = 6.5;
const ROW_H = 25.8;
const ROWS_TOP_GAP = 7.1;
const ROWS_BOTTOM_GAP = 11.8;
const HEAD_BTN_GAP = 6.3;
const BTN_H = 31.3;
const BTN_GAP = 6;
const BOTTOM = 6;
const ICON_X = 21.6;
const TEXT_X = 34.7;
const RIGHT_X = 21;
const BTN_ICON_L = 11;
const BTN_TEXT_L = 28.7;
const BTN_PAD_R = 15;
const CONTROLS_DELAY = 0.88;
/** Spinner turns per second: 20/19, so one demo cycle of 9.5 s holds a whole number of turns. */
const SPIN = 20 / 19;
const TXT = "0.865em";

/* demo timing, seconds of run clock */
const IDLE_HOLD = 0.8;
const ASK_HOLD = 1.5;
const FINISH_HOLD = 1.4;

const u = (n: number) => `${n / 13}em`;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOut = (p: number) => 1 - (1 - p) ** 3;
const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

/* ---------- colour mixing ---------- */
function parseColor(c: string): [number, number, number, number] | null {
  const s = c.trim();
  if (s[0] === "#") {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4)
      h = h
        .split("")
        .map((x) => x + x)
        .join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const n = parseInt(h.slice(0, 6), 16);
    return [
      (n >> 16) & 255,
      (n >> 8) & 255,
      n & 255,
      h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1,
    ];
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/i);
  const body = m?.[1];
  if (body) {
    const p = body
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((v) => (v.endsWith("%") ? parseFloat(v) / 100 : parseFloat(v)));
    const red = p[0];
    const green = p[1];
    const blue = p[2];
    const alpha = p.length > 3 ? p[3] : 1;
    if (
      red !== undefined &&
      green !== undefined &&
      blue !== undefined &&
      alpha !== undefined &&
      [red, green, blue].every((v) => !Number.isNaN(v))
    ) {
      return [red, green, blue, alpha];
    }
  }
  return null;
}
function mixColor(a: string, b: string, p: number): string {
  if (p <= 0) return a;
  if (p >= 1) return b;
  const A = parseColor(a);
  const B = parseColor(b);
  if (!A || !B) return p < 0.5 ? a : b;
  const k = (i: number) => {
    const av = A[i] ?? 0;
    const bv = B[i] ?? 0;
    return av + (bv - av) * p;
  };
  return `rgba(${Math.round(k(0))}, ${Math.round(k(1))}, ${Math.round(k(2))}, ${k(3).toFixed(3)})`;
}

/* ---------- analytic damped spring (deterministic, retargetable) ---------- */
class Spring {
  target: number;
  x0 = 0;
  v0 = 0;
  t0 = 0;
  w: number;
  z: number;
  constructor(value: number, response: number, damping: number) {
    this.target = value;
    this.w = (2 * Math.PI) / response;
    this.z = damping;
  }
  private disp(dt: number): number {
    if (dt <= 0) return this.x0;
    const { w, z, x0, v0 } = this;
    if (z < 1) {
      const wd = w * Math.sqrt(1 - z * z);
      return (
        Math.exp(-z * w * dt) *
        (x0 * Math.cos(wd * dt) + ((v0 + z * w * x0) / wd) * Math.sin(wd * dt))
      );
    }
    return Math.exp(-w * dt) * (x0 + (v0 + w * x0) * dt);
  }
  get(t: number, still = false): number {
    if (still) return this.target;
    return this.target + this.disp(t - this.t0);
  }
  vel(t: number): number {
    const dt = t - this.t0;
    return (this.disp(dt + 0.001) - this.disp(dt)) / 0.001;
  }
  set(target: number, t: number, still = false, response?: number, damping?: number) {
    if (target === this.target && !still) return;
    if (still) {
      this.target = target;
      this.x0 = 0;
      this.v0 = 0;
      this.t0 = t;
      return;
    }
    const cur = this.get(t);
    const v = this.vel(t);
    if (response) this.w = (2 * Math.PI) / response;
    if (damping) this.z = damping;
    this.target = target;
    this.x0 = cur - target;
    this.v0 = v;
    this.t0 = t;
  }
  jump(value: number, t: number) {
    this.target = value;
    this.x0 = 0;
    this.v0 = 0;
    this.t0 = t;
  }
  settled(t: number): boolean {
    return Math.abs(this.disp(t - this.t0)) < 0.02 && Math.abs(this.vel(t)) < 0.05;
  }
}

/* ---------- icons ---------- */
const ICON_PATHS: Record<string, string> = {
  package: "M12 2.9 19.8 7.3v9.4L12 21.1 4.2 16.7V7.3Z M4.5 7.5 12 11.9l7.5-4.4 M12 11.9v9",
  file: "M6.6 3h7.3l4 4v13.2a.8.8 0 0 1-.8.8H6.6a.8.8 0 0 1-.8-.8V3.8a.8.8 0 0 1 .8-.8Z M13.6 3.2v4.2h4.1 M9 12.6h6 M9 16.2h6",
  lock: "M6.6 10.6h10.8a1 1 0 0 1 1 1v7.9a1 1 0 0 1-1 1H6.6a1 1 0 0 1-1-1v-7.9a1 1 0 0 1 1-1Z M8.6 10.6V8a3.4 3.4 0 0 1 6.8 0v2.6",
  flask:
    "M9.4 3.2h5.2 M10.4 3.2v6L5.3 18.2A1.8 1.8 0 0 0 6.9 21h10.2a1.8 1.8 0 0 0 1.6-2.8L13.6 9.2v-6 M7.4 15.2h9.2",
  globe:
    "M3.2 12a8.8 8.8 0 1 0 17.6 0a8.8 8.8 0 1 0-17.6 0 M3.6 12h16.8 M12 3.3c2.3 2.4 3.4 5.3 3.4 8.7s-1.1 6.3-3.4 8.7c-2.3-2.4-3.4-5.3-3.4-8.7S9.7 5.7 12 3.3Z",
  search: "M4.2 10.6a6.4 6.4 0 1 0 12.8 0a6.4 6.4 0 1 0-12.8 0 M15.4 15.4l5 5",
  pencil: "M15.6 4.4l4 4L8.6 19.4 4 20l.6-4.6Z M13.4 6.6l4 4",
  terminal:
    "M4.6 4.6h14.8a1 1 0 0 1 1 1v12.8a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1V5.6a1 1 0 0 1 1-1Z M7.6 9.4l2.8 2.6-2.8 2.6 M12.6 14.8h3.8",
  folder: "M3.6 6.6a1 1 0 0 1 1-1h4.9l2 2.1h7.9a1 1 0 0 1 1 1v9.7a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1Z",
  cloud: "M7.2 18.6h9.9a3.9 3.9 0 0 0 .5-7.8A5.4 5.4 0 0 0 7.2 9.6a4.5 4.5 0 0 0 0 9Z",
  chat: "M4.6 5h14.8a1 1 0 0 1 1 1v9.4a1 1 0 0 1-1 1h-9.2L5.8 19.8v-3.4H4.6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z",
  spark:
    "M12 3.6c.6 4.5 2.9 6.8 7.4 7.4-4.5.6-6.8 2.9-7.4 7.4-.6-4.5-2.9-6.8-7.4-7.4 4.5-.6 6.8-2.9 7.4-7.4Z",
  clock: "M3.8 12a8.2 8.2 0 1 0 16.4 0a8.2 8.2 0 1 0-16.4 0 M12 7.6V12l2.9 1.9",
  question:
    "M3.6 12a8.4 8.4 0 1 0 16.8 0a8.4 8.4 0 1 0-16.8 0 M9.7 9.6a2.4 2.4 0 0 1 4.6 1c0 1.6-2.3 1.9-2.3 3.4 M12 17.1v.2",
  check: "M5 12.6l4.4 4.4L19 7.4",
  x: "M7 7l10 10 M17 7L7 17",
  arrow: "M7.4 16.6l9.2-9.2 M9.4 7.4h7.2v7.2",
  refresh: "M19.4 12a7.4 7.4 0 1 1-2.2-5.3 M19.6 4.4v4.5h-4.5",
  stop: "M7.6 6.6h8.8a1 1 0 0 1 1 1v8.8a1 1 0 0 1-1 1H7.6a1 1 0 0 1-1-1V7.6a1 1 0 0 1 1-1Z",
  pause: "M9 6.4v11.2 M15 6.4v11.2",
  play: "M8.4 5.8 18.2 12l-9.8 6.2Z",
};

function Glyph({
  name,
  size,
  color,
  weight = 2.1,
  fill = false,
}: {
  name: string;
  size: number;
  color: string;
  weight?: number;
  fill?: boolean;
}) {
  const d = ICON_PATHS[name];
  if (!d) return null;
  return (
    <svg
      width={u(size)}
      height={u(size)}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block", overflow: "visible" }}
    >
      <path
        d={d}
        fill={fill ? color : "none"}
        stroke={color}
        strokeWidth={weight}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ---------- the run as data ---------- */
type HeadKind = "idle" | "run" | "paused" | "ask" | "done" | "stopped";
type BtnSet = "none" | "run" | "paused" | "ask" | "done";
interface LogItem {
  id: string;
  title: string;
  icon: RunCardIconName;
  dur: number | null;
  state: RunCardStepState;
}
interface View {
  status: RunCardStatus;
  headKey: string;
  headKind: HeadKind;
  headText: string;
  headStep: string | null;
  log: LogItem[];
  buttons: BtnSet;
  timer: number;
  question: string;
}

function buildView(
  steps: RunCardStep[],
  status: RunCardStatus,
  current: string | undefined,
  ask: string | null | undefined,
  timer: number,
  labels: Required<RunCardLabels>,
  result: string,
  measured: Record<string, number>,
  showControls = true,
): View {
  const log: LogItem[] =
    status === "idle"
      ? []
      : steps
          .filter((s) => s.state === "done" || s.state === "skipped" || s.state === "failed")
          .map((s) => ({
            id: s.id,
            title: s.title,
            icon: s.icon ?? "none",
            dur: s.duration ?? measured[s.id] ?? null,
            state: s.state as RunCardStepState,
          }));
  const cur =
    steps.find((s) => s.id === current) ?? steps.find((s) => s.state === "running") ?? null;
  const asking = status === "asking" || (!!ask && (status === "running" || status === "paused"));
  const question = ask || cur?.ask || "";
  let headKind: HeadKind;
  let headText: string;
  let headKey: string;
  let buttons: BtnSet;
  if (status === "idle") {
    headKind = "idle";
    headText = labels.idle;
    headKey = "idle";
    buttons = "none";
  } else if (status === "finished") {
    headKind = "done";
    headText = result ? `${labels.finished} · ${result}` : labels.finished;
    headKey = `done:${headText}`;
    buttons = "done";
  } else if (status === "stopped") {
    const n = log.filter((l) => l.state === "done").length;
    headKind = "stopped";
    headText = `${labels.stopped} · ${n} of ${steps.length} steps`;
    headKey = `stopped:${headText}`;
    buttons = "done";
  } else if (asking && question) {
    headKind = "ask";
    headText = question;
    headKey = `ask:${question}`;
    buttons = "ask";
  } else {
    headKind = status === "paused" ? "paused" : "run";
    headText = cur ? cur.title : "";
    headKey = `step:${cur ? cur.id : ""}`;
    buttons = status === "paused" ? "paused" : "run";
  }
  return {
    status,
    headKey,
    headKind,
    headText,
    headStep: cur ? cur.id : null,
    log,
    buttons: showControls ? buttons : "none",
    timer,
    question,
  };
}

/* ---------- the uncontrolled demo engine (run clock in seconds) ---------- */
interface Engine {
  rc: number;
  status: RunCardStatus;
  idx: number;
  stepStart: number;
  runStart: number;
  endAt: number;
  phaseAt: number;
  states: RunCardStepState[];
  durs: (number | null)[];
  asked: boolean[];
  interacted: boolean;
  held: boolean;
  sig: string;
}
function newEngine(steps: RunCardStep[]): Engine {
  return {
    rc: 0,
    status: "idle",
    idx: -1,
    stepStart: 0,
    runStart: 0,
    endAt: 0,
    phaseAt: 0,
    states: steps.map(() => "pending" as RunCardStepState),
    durs: steps.map(() => null),
    asked: steps.map(() => false),
    interacted: false,
    held: false,
    sig: steps.map((s) => s.id).join("|"),
  };
}
const planDur = (s: RunCardStep) => Math.max(0.3, s.duration ?? 1.3);
const askAt = (d: number) => Math.min(1.1, d * 0.37);

function engStart(e: Engine, steps: RunCardStep[], at: number) {
  e.states = steps.map(() => "pending" as RunCardStepState);
  e.durs = steps.map(() => null);
  e.asked = steps.map(() => false);
  e.runStart = at;
  e.stepStart = at;
  e.phaseAt = at;
  if (!steps.length) {
    e.status = "finished";
    e.endAt = at;
    return;
  }
  e.status = "running";
  e.idx = 0;
  e.states[0] = "running";
}
function engComplete(e: Engine, steps: RunCardStep[], state: RunCardStepState, at: number) {
  const i = e.idx;
  e.states[i] = state;
  e.durs[i] = Math.round((at - e.stepStart) * 10) / 10;
  if (i + 1 < steps.length) {
    e.idx = i + 1;
    e.states[e.idx] = "running";
    e.stepStart = at;
    e.status = "running";
  } else {
    e.status = "finished";
    e.phaseAt = at;
    e.endAt = at;
  }
}
function engAdvance(e: Engine, steps: RunCardStep[], autoPlay: boolean, loop: boolean) {
  for (let guard = 0; guard < 24; guard++) {
    if (e.status === "idle") {
      if (autoPlay && !e.interacted && e.rc - e.phaseAt >= IDLE_HOLD) {
        engStart(e, steps, e.phaseAt + IDLE_HOLD);
        continue;
      }
    } else if (e.status === "running") {
      const s = steps[e.idx];
      if (!s) return;
      const d = planDur(s);
      if (s.ask && !e.asked[e.idx] && e.rc - e.stepStart >= askAt(d)) {
        e.asked[e.idx] = true;
        e.status = "asking";
        e.phaseAt = e.stepStart + askAt(d);
        continue;
      }
      if (e.rc - e.stepStart >= d) {
        engComplete(e, steps, "done", e.stepStart + d);
        continue;
      }
    } else if (e.status === "asking") {
      if (!e.interacted && e.rc - e.phaseAt >= ASK_HOLD) {
        e.status = "running";
        continue;
      }
    } else if (e.status === "finished") {
      if (autoPlay && loop && !e.interacted && e.rc - e.phaseAt >= FINISH_HOLD) {
        engStart(e, steps, e.phaseAt + FINISH_HOLD);
        continue;
      }
    }
    break;
  }
}

/* ---------- animation records ---------- */
interface TitleRec {
  key: string;
  text: string;
  kind: HeadKind;
  t0: number;
  out: number | null;
  gone: boolean;
}
interface RowRec {
  item: LogItem;
  t0: number;
  fromHead: boolean;
  removeT: number | null;
  y: Spring;
}
interface Anim {
  init: boolean;
  sig: string;
  titles: TitleRec[];
  headKind: HeadKind;
  bgFrom: string;
  bgT0: number;
  iconKind: HeadKind;
  iconPrev: HeadKind | null;
  iconT0: number;
  sheenT0: number;
  rows: RowRec[];
  btn: BtnSet;
  btnPrev: BtnSet;
  btnT0: number;
  btnPending: BtnSet | null;
  btnShowAt: number;
  btnColT0: number;
  btnFrom: [string, string, string, string];
  w1: Spring;
  w2: Spring;
  height: Spring;
  inset: Spring;
  timer: { ch: string; prev: string; t0: number }[];
  headStep: string | null;
  stepSeen: Record<string, number>;
  measured: Record<string, number>;
  lastStatus: RunCardStatus | null;
  boxAt: number;
}

function newAnim(): Anim {
  return {
    init: false,
    sig: "",
    titles: [],
    headKind: "idle",
    bgFrom: "",
    bgT0: -10,
    iconKind: "idle",
    iconPrev: null,
    iconT0: -10,
    sheenT0: -10,
    rows: [],
    btn: "none",
    btnPrev: "none",
    btnT0: -10,
    btnPending: null,
    btnShowAt: 0,
    btnColT0: -10,
    btnFrom: ["", "", "", ""],
    w1: new Spring(80, 0.38, 0.74),
    w2: new Spring(70, 0.38, 0.74),
    height: new Spring(PAD_IDLE * 2 + HEAD_H, 0.36, 0.68),
    inset: new Spring(PAD_IDLE, 0.42, 0.8),
    timer: [],
    headStep: null,
    stepSeen: {},
    measured: {},
    lastStatus: null,
    boxAt: 0,
  };
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec + 1e-6));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}
function fmtDur(d: number | null, state: RunCardStepState, skipped: string): string {
  if (state === "skipped") return skipped;
  if (d == null) return "";
  return d < 60 ? `${d.toFixed(1)}s` : `${Math.floor(d / 60)}m ${Math.round(d % 60)}s`;
}

function useReducedMotion(): boolean {
  const [r, setR] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const f = () => setR(mq.matches);
    f();
    mq.addEventListener?.("change", f);
    return () => mq.removeEventListener?.("change", f);
  }, []);
  return r;
}

/** Per-character blur-in of a title; plain text once it has settled. */
function BlurText({ text, t0, t, still }: { text: string; t0: number; t: number; still: boolean }) {
  const n = text.length;
  const stagger = Math.min(0.012, 0.17 / Math.max(1, n));
  const dur = 0.22;
  if (still || t >= t0 + n * stagger + dur) return <>{text}</>;
  return (
    <>
      {Array.from(text).map((ch, i) => {
        const p = easeOut(clamp01((t - t0 - i * stagger) / dur));
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: character position is the animation identity.
            key={i}
            style={{
              display: "inline-block",
              whiteSpace: "pre",
              opacity: p,
              filter: p < 1 ? `blur(${((1 - p) * 0.34).toFixed(3)}em)` : undefined,
            }}
          >
            {ch}
          </span>
        );
      })}
    </>
  );
}

type RunCardButtonDef = {
  key: string;
  label: string;
  icon: string;
  variant: "primary" | "secondary" | "danger";
};

function btnDefs(set: BtnSet, L: Required<RunCardLabels>): [RunCardButtonDef, RunCardButtonDef] {
  switch (set) {
    case "ask":
      return [
        { key: "allow", label: L.allow, icon: "check", variant: "primary" as const },
        { key: "deny", label: L.deny, icon: "x", variant: "secondary" as const },
      ];
    case "done":
      return [
        { key: "review", label: L.review, icon: "arrow", variant: "primary" as const },
        { key: "rerun", label: L.rerun, icon: "refresh", variant: "secondary" as const },
      ];
    case "paused":
      return [
        { key: "resume", label: L.resume, icon: "play", variant: "secondary" as const },
        { key: "stop", label: L.stop, icon: "stop", variant: "danger" as const },
      ];
    default:
      return [
        { key: "pause", label: L.pause, icon: "pause", variant: "secondary" as const },
        { key: "stop", label: L.stop, icon: "stop", variant: "danger" as const },
      ];
  }
}

export function RunCard({
  steps = SAMPLE_STEPS,
  status,
  current,
  ask,
  elapsed,
  controls = true,
  reserveHeight = true,
  result = "build ready",
  autoPlay = true,
  loop = true,
  maxRows = 4,
  labels,
  size = "fit",
  title = "Agent run",
  onStart,
  onPause,
  onResume,
  onStop,
  onAllow,
  onDeny,
  onReview,
  onRerun,
  onStatusChange,
  background = "#fdfdfd",
  border = "#e6e5e2",
  surface = "#e5e4de",
  idleSurface = "#edece8",
  color = "#181713",
  muted = "#7a7875",
  iconColor = "#82807c",
  accent = "#181713",
  accentText = "#ffffff",
  secondary = "#edece8",
  danger = "#dc3c4e",
  dangerSurface = "#fae8e7",
  askSurface = "#fdeee6",
  askColor = "#dc7440",
  success = "#1cb056",
  successText = "#ffffff",
  font = FONT_STACK,
  className,
  style,
}: RunCardProps) {
  const L = React.useMemo(() => ({ ...DEFAULT_LABELS, ...(labels || {}) }), [labels]);
  const reduced = useReducedMotion();
  const controlled = status !== undefined;
  const rootRef = React.useRef(null as HTMLDivElement | null);
  const measureRef = React.useRef(null as HTMLDivElement | null);
  const [box, setBox] = React.useState({ w: 0, h: 0 });
  const [widths, setWidths] = React.useState({} as Record<string, number>);
  const [, setFrame] = React.useState(0);
  const uid = React.useId().replace(/[^a-zA-Z0-9]/g, "");
  const cls = `lsrc${uid}`;

  const eng = React.useRef(newEngine(steps) as Engine);
  const anim = React.useRef(newAnim() as Anim);
  const ctlClock = React.useRef({ acc: 0, counting: false, status: "idle" as RunCardStatus });
  const nowRef = React.useRef(0);
  const visRef = React.useRef(true);
  const cb = React.useRef({ onStatusChange });
  cb.current = { onStatusChange };

  // Steps changed shape: restart the demo engine.
  const sig = steps.map((s) => s.id).join("|");
  if (eng.current.sig !== sig) eng.current = newEngine(steps);

  // Reduced motion: hold the demo on a settled mid-run frame until someone presses a button.
  const heldInit = React.useRef(false);
  if (!controlled && reduced && !heldInit.current && !eng.current.interacted) {
    heldInit.current = true;
    const e = newEngine(steps);
    const target =
      IDLE_HOLD + (steps[0] ? planDur(steps[0]) : 0) + (steps[1] ? planDur(steps[1]) : 0) + 0.3;
    while (e.rc < target) {
      e.rc = Math.min(target, e.rc + 0.05);
      engAdvance(e, steps, true, false);
    }
    e.held = true;
    eng.current = e;
    anim.current = newAnim();
  }
  if (!reduced) heldInit.current = false;

  // Size: fit to the container or a fixed scale.
  React.useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Button label widths, in card units.
  // biome-ignore lint/correctness/useExhaustiveDependencies: label text, font and box size affect the hidden measurement DOM read by this effect.
  React.useLayoutEffect(() => {
    const m = measureRef.current;
    if (!m) return;
    const read = () => {
      const fs = parseFloat(getComputedStyle(m).fontSize) || 13;
      const out: Record<string, number> = {};
      m.querySelectorAll<HTMLElement>("[data-k]").forEach((n) => {
        out[n.dataset.k as string] = (n.getBoundingClientRect().width / (fs / 0.865)) * 13;
      });
      setWidths(out);
    };
    read();
    type DocumentWithFonts = Document & { fonts?: { ready?: Promise<unknown> } };
    (document as DocumentWithFonts).fonts?.ready?.then(read).catch(() => {});
  }, [L, font, box.w, box.h]);

  // Visibility: pause offscreen and in hidden tabs.
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const el = rootRef.current;
    let onScreen = true;
    const upd = () => {
      const v =
        onScreen && (typeof document === "undefined" || document.visibilityState !== "hidden");
      visRef.current = v;
      setVisible(v);
    };
    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((en) => {
        onScreen = en.some((x) => x.isIntersecting);
        upd();
      });
      io.observe(el);
    }
    document.addEventListener("visibilitychange", upd);
    return () => {
      io?.disconnect();
      document.removeEventListener("visibilitychange", upd);
    };
  }, []);

  // The loop.
  const propsRef = React.useRef({ steps, autoPlay, loop, controlled, status });
  propsRef.current = { steps, autoPlay, loop, controlled, status };
  React.useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let last = performance.now() / 1000;
    nowRef.current = last;
    const tick = () => {
      const t = performance.now() / 1000;
      const dt = t - last;
      last = t;
      nowRef.current = t;
      const P = propsRef.current;
      if (!P.controlled) {
        const e = eng.current;
        if (!e.held && e.status !== "paused" && e.status !== "stopped") {
          e.rc += Math.min(dt, 0.1);
          engAdvance(e, P.steps, P.autoPlay, P.loop);
        }
      } else {
        const c = ctlClock.current;
        if (c.counting) c.acc += Math.min(dt, 5);
      }
      setFrame((f) => (f + 1) % 1000000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  // Controlled timer bookkeeping.
  if (controlled) {
    const c = ctlClock.current;
    if (c.status !== status) {
      if (status === "idle") c.acc = 0;
      if (
        (c.status === "finished" || c.status === "stopped") &&
        (status === "running" || status === "asking")
      )
        c.acc = 0;
      c.status = status as RunCardStatus;
    }
    c.counting = status === "running" || status === "asking";
  }

  /* ----- derive the view ----- */
  const t = nowRef.current || (typeof performance !== "undefined" ? performance.now() / 1000 : 0);
  const A = anim.current;
  let view: View;
  if (controlled) {
    view = buildView(
      steps,
      status as RunCardStatus,
      current,
      ask,
      elapsed ?? ctlClock.current.acc,
      L,
      result,
      A.measured,
      controls,
    );
  } else {
    const e = eng.current;
    const st = steps.map((s, i) => ({
      ...s,
      state: e.states[i] ?? "pending",
      duration: e.durs[i] ?? undefined,
    }));
    const timer =
      e.status === "idle"
        ? 0
        : (e.status === "finished" || e.status === "stopped" ? e.endAt : e.rc) - e.runStart;
    const engineStep = e.idx >= 0 ? steps[e.idx] : undefined;
    view = buildView(
      st,
      e.status,
      engineStep?.id,
      e.status === "asking" ? (engineStep?.ask ?? null) : null,
      timer,
      L,
      result,
      {},
      controls,
    );
  }

  const still = reduced;
  const headBg = (k: HeadKind) =>
    k === "idle" || k === "stopped"
      ? idleSurface
      : k === "ask"
        ? askSurface
        : k === "done"
          ? success
          : surface;
  const variantCols = (v: "primary" | "secondary" | "danger"): [string, string] =>
    v === "primary"
      ? [accent, accentText]
      : v === "danger"
        ? [dangerSurface, danger]
        : [secondary, color];
  const btnWidth = (label: string) =>
    BTN_TEXT_L + (widths[`l:${label}`] ?? label.length * 6.2) + BTN_PAD_R;

  const rowTop = (slot: number) => PAD + HEAD_H + ROWS_TOP_GAP + slot * ROW_H;
  const heightFor = (rows: number, btn: boolean) => {
    if (!btn && rows === 0) return PAD_IDLE * 2 + HEAD_H;
    const body =
      rows > 0
        ? ROWS_TOP_GAP + rows * ROW_H + (btn ? ROWS_BOTTOM_GAP : BOTTOM)
        : btn
          ? HEAD_BTN_GAP
          : PAD;
    return PAD + HEAD_H + body + (btn ? BTN_H + BOTTOM : 0);
  };

  // Pending button reveal (the card unfolds a beat after the run starts).
  const applyBtn = (set: BtnSet, at: number) => {
    const cols = (s: BtnSet, i: 0 | 1, _tt: number): [string, string] => {
      if (s === "none") return ["", ""];
      return variantCols(btnDefs(s, L)[i].variant);
    };
    // remember the colours shown right now so the tween starts from them
    const p0 = clamp01((at - A.btnColT0) / 0.28);
    const prevDefs = A.btn === "none" ? null : btnDefs(A.btn, L);
    if (prevDefs) {
      const c0 = cols(A.btn, 0, at);
      const c1 = cols(A.btn, 1, at);
      A.btnFrom = [
        A.btnFrom[0] ? mixColor(A.btnFrom[0], c0[0], easeOut(p0)) : c0[0],
        A.btnFrom[1] ? mixColor(A.btnFrom[1], c0[1], easeOut(p0)) : c0[1],
        A.btnFrom[2] ? mixColor(A.btnFrom[2], c1[0], easeOut(p0)) : c1[0],
        A.btnFrom[3] ? mixColor(A.btnFrom[3], c1[1], easeOut(p0)) : c1[1],
      ];
    }
    const wasNone = A.btn === "none";
    A.btnPrev = A.btn;
    A.btn = set;
    A.btnT0 = at;
    A.btnColT0 = wasNone ? -10 : at;
    if (wasNone) A.btnFrom = ["", "", "", ""];
    if (set !== "none") {
      const d = btnDefs(set, L);
      if (wasNone) {
        A.w1.jump(btnWidth(d[0].label), at);
        A.w2.jump(btnWidth(d[1].label), at);
      } else {
        A.w1.set(btnWidth(d[0].label), at, still);
        A.w2.set(btnWidth(d[1].label), at, still);
      }
    }
  };

  const activeRows = () => A.rows.filter((r) => r.removeT === null);
  const retargetBox = (at: number, collapse = false) => {
    const n = activeRows().length;
    const btn = A.btn !== "none";
    A.height.set(heightFor(n, btn), at, still, collapse ? 0.3 : 0.36, collapse ? 0.6 : 0.68);
    A.inset.set(btn || n > 0 ? PAD : PAD_IDLE, at, still);
  };

  if (A.boxAt && t >= A.boxAt) {
    const at = A.boxAt;
    A.boxAt = 0;
    retargetBox(at, true);
  }
  if (A.btnPending && t >= A.btnShowAt) {
    const s = A.btnPending;
    A.btnPending = null;
    applyBtn(s, A.btnShowAt);
    retargetBox(A.btnShowAt);
  }

  // Diff the view against what is on screen and start animations.
  const viewSig = [
    view.headKey,
    view.headKind,
    view.log.map((l) => `${l.id}:${l.state}`).join(","),
    view.buttons,
    maxRows,
    L.idle,
  ].join("|");
  if (A.sig !== viewSig) {
    const first = !A.init;
    const at = first ? t - 10 : t;
    A.init = true;
    A.sig = viewSig;

    // measured durations for controlled steps
    if (view.headStep && view.headStep !== A.headStep && view.headKind !== "idle")
      A.stepSeen[view.headStep] = t;
    const prevHeadKey = A.titles.length ? (A.titles[A.titles.length - 1]?.key ?? "") : "";

    // rows
    const ids = new Set(view.log.map((l) => l.id));
    let cleared = 0;
    for (const r of A.rows)
      if (r.removeT === null && !ids.has(r.item.id)) {
        r.removeT = at;
        cleared++;
      }
    const resetting = cleared > 0 && view.log.length === 0 && !still;
    let dropped = false;
    const have = new Set(A.rows.filter((r) => r.removeT === null).map((r) => r.item.id));
    for (const item of view.log) {
      if (have.has(item.id)) continue;
      const seenAt = A.stepSeen[item.id];
      if (item.dur == null && seenAt != null) {
        item.dur = Math.round((t - seenAt) * 10) / 10;
        A.measured[item.id] = item.dur;
      }
      const fromHead = !first && prevHeadKey === `step:${item.id}`;
      if (fromHead) dropped = true;
      const insetNow = A.inset.get(at, still);
      const y = new Spring(0, 0.24, 0.84);
      y.jump(fromHead ? insetNow + HEAD_H / 2 - ROW_H / 2 : 0, at);
      A.rows.push({ item: { ...item }, t0: at, fromHead, removeT: null, y });
    }
    // order and overflow
    const order = new Map(view.log.map((l, i) => [l.id, i]));
    const act = A.rows
      .filter((r) => r.removeT === null)
      .sort((a, b) => (order.get(a.item.id) ?? 0) - (order.get(b.item.id) ?? 0));
    const excess = Math.max(0, act.length - maxRows);
    act.forEach((r, i) => {
      const slot = i - excess;
      if (i < excess) r.removeT = at;
      const target = rowTop(slot);
      if (r.t0 === at && !r.fromHead) r.y.jump(target, at);
      else r.y.set(target, at, still);
    });
    // rows removed in a reset stay where they are
    A.rows = A.rows.filter((r) => r.removeT === null || at - r.removeT < 0.6);

    // header
    if (view.headKey !== prevHeadKey) {
      const cur = A.titles[A.titles.length - 1];
      if (cur) {
        cur.out = at;
        cur.gone = dropped;
      }
      A.titles = A.titles.filter((x) => x.out === null || at - x.out < 0.3);
      A.titles.push({
        key: view.headKey,
        text: view.headText,
        kind: view.headKind,
        t0: first ? at : at + (dropped ? 0.16 : 0.08),
        out: null,
        gone: false,
      });
    }
    if (view.headKind !== A.headKind) {
      const p = easeOut(clamp01((at - A.bgT0) / 0.3));
      A.bgFrom = A.bgFrom ? mixColor(A.bgFrom, headBg(A.headKind), p) : headBg(A.headKind);
      A.bgT0 = first ? -10 : at;
      A.iconPrev = first ? null : A.iconKind;
      A.iconKind = view.headKind;
      A.iconT0 = at;
      if (view.headKind === "done" && !first) A.sheenT0 = at + 0.3;
      A.headKind = view.headKind;
    }
    A.headStep = view.headStep;

    // buttons
    if (view.buttons !== A.btn || A.btnPending) {
      if (view.buttons !== "none" && A.btn === "none" && !first && !still) {
        if (!A.btnPending) {
          A.btnPending = view.buttons;
          A.btnShowAt = at + CONTROLS_DELAY;
        } else A.btnPending = view.buttons;
      } else {
        A.btnPending = null;
        if (view.buttons !== A.btn) applyBtn(view.buttons, at);
      }
    }
    if (resetting) A.boxAt = at + 0.15;
    else if (!A.boxAt) retargetBox(at);
    if (first) {
      A.height.jump(A.height.target, at);
      A.inset.jump(A.inset.target, at);
    }
  }

  // keep button widths in step with measured labels
  if (A.btn !== "none") {
    const d = btnDefs(A.btn, L);
    const a = btnWidth(d[0].label);
    const b = btnWidth(d[1].label);
    if (Math.abs(A.w1.target - a) > 0.01) A.w1.set(a, t, still);
    if (Math.abs(A.w2.target - b) > 0.01) A.w2.set(b, t, still);
  }

  // timer digits
  const tStr = fmtTime(view.timer);
  if (A.timer.length !== tStr.length)
    A.timer = Array.from(tStr).map((ch) => ({ ch, prev: ch, t0: -10 }));
  else
    Array.from(tStr).forEach((ch, i) => {
      const digit = A.timer[i];
      if (digit && digit.ch !== ch) A.timer[i] = { ch, prev: digit.ch, t0: t };
    });

  // status callback
  React.useEffect(() => {
    if (A.lastStatus !== view.status) {
      const was = A.lastStatus;
      A.lastStatus = view.status;
      if (was !== null) cb.current.onStatusChange?.(view.status);
    }
  });

  /* ----- actions ----- */
  const stepId = view.headStep;
  const touch = () => {
    const e = eng.current;
    e.interacted = true;
    e.held = false;
  };
  const press = (key: string) => {
    const e = eng.current;
    const P = steps;
    switch (key) {
      case "pause":
        onPause?.(stepId);
        if (!controlled) {
          touch();
          if (e.status === "running" || e.status === "asking") e.status = "paused";
        }
        break;
      case "resume":
        onResume?.(stepId);
        if (!controlled) {
          touch();
          if (e.status === "paused") e.status = "running";
        }
        break;
      case "stop":
        onStop?.(stepId);
        if (!controlled) {
          touch();
          e.status = "stopped";
          e.endAt = e.rc;
          if (e.idx >= 0 && e.states[e.idx] === "running") e.states[e.idx] = "pending";
        }
        break;
      case "allow":
        onAllow?.(stepId, view.question);
        if (!controlled) {
          touch();
          if (e.status === "asking") e.status = "running";
        }
        break;
      case "deny":
        onDeny?.(stepId, view.question);
        if (!controlled) {
          touch();
          if (e.status === "asking") engComplete(e, P, "skipped", e.rc);
        }
        break;
      case "review":
        onReview?.();
        if (!controlled) touch();
        break;
      case "rerun":
        onRerun?.();
        if (!controlled) {
          touch();
          engStart(e, P, e.rc);
        }
        break;
    }
    setFrame((f) => f + 1);
  };
  const canStart =
    view.status === "idle" &&
    (controlled ? !!onStart : !autoPlay || eng.current.interacted || reduced);
  const startRun = () => {
    onStart?.();
    if (!controlled) {
      touch();
      engStart(eng.current, steps, eng.current.rc);
    }
    setFrame((f) => f + 1);
  };

  /* ----- layout ----- */
  const maxH = heightFor(maxRows, controls);
  const fit = size === "fit";
  const s = fit
    ? box.w > 0 && box.h > 0
      ? Math.max(0.5, Math.min(2.4, (box.w * 0.74) / CARD_W, (box.h * 0.86) / maxH))
      : 1
    : (size as number);
  const fontPx = 13 * s;
  const cardLeft = fit
    ? Math.max(0, (box.w - CARD_W * s) / 2)
    : Math.max(0, (box.w - CARD_W * s) / 2);
  const cardTop = fit ? Math.max(0, (box.h - maxH * s) / 2) : 0;

  const H = A.height.get(t, still);
  const inset = A.inset.get(t, still);
  const headW = CARD_W - inset * 2;

  // header colours
  const bgP = still ? 1 : easeOut(clamp01((t - A.bgT0) / 0.3));
  const headFill = A.bgFrom ? mixColor(A.bgFrom, headBg(A.headKind), bgP) : headBg(A.headKind);
  const textCol = (k: HeadKind) => (k === "done" ? successText : k === "idle" ? muted : color);
  const timerCol = A.headKind === "done" ? successText : muted;

  const blurOut = (t0: number, dur = 0.14) => {
    const p = still ? 1 : easeOut(clamp01((t - t0) / dur));
    return {
      opacity: 1 - p,
      filter: p > 0 && p < 1 ? `blur(${(p * 0.34).toFixed(3)}em)` : undefined,
    };
  };
  const blurIn = (t0: number, dur = 0.24) => {
    const p = still ? 1 : easeOut(clamp01((t - t0) / dur));
    return { opacity: p, filter: p < 1 ? `blur(${((1 - p) * 0.34).toFixed(3)}em)` : undefined, p };
  };

  const headIcon = (k: HeadKind) => {
    if (k === "run") {
      const ang = still ? 40 : ((t * SPIN) % 1) * 360;
      return (
        <svg
          width={u(11.5)}
          height={u(11.5)}
          viewBox="0 0 24 24"
          aria-hidden="true"
          style={{ display: "block", transform: `rotate(${ang}deg)` }}
        >
          <circle
            cx="12"
            cy="12"
            r="8.6"
            fill="none"
            stroke={iconColor}
            strokeOpacity={0.35}
            strokeWidth="2.4"
          />
          <path
            d="M12 3.4a8.6 8.6 0 0 1 8.6 8.6"
            fill="none"
            stroke={color}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );
    }
    if (k === "paused") return <Glyph name="pause" size={11} color={color} weight={2.8} />;
    if (k === "ask") return <Glyph name="question" size={12} color={askColor} weight={2.1} />;
    if (k === "done") return <Glyph name="check" size={11.5} color={successText} weight={2.5} />;
    if (k === "stopped") return <Glyph name="stop" size={11} color={iconColor} weight={2.2} />;
    return <Glyph name="clock" size={11.5} color={iconColor} weight={2.1} />;
  };

  const iconP = still ? 1 : clamp01((t - A.iconT0) / 0.22);
  const sheenP = still ? -1 : (t - A.sheenT0) / 0.42;

  // live text for screen readers
  const liveText =
    view.headKind === "idle"
      ? L.idle
      : view.headKind === "ask"
        ? `Needs your permission: ${view.headText}`
        : view.headKind === "done"
          ? view.headText
          : view.headKind === "stopped"
            ? view.headText
            : view.headKind === "paused"
              ? `Paused: ${view.headText}`
              : `Running: ${view.headText}`;

  // buttons
  const btnVisSet = A.btn;
  const btnAppear =
    A.btnPrev === "none" && A.btn !== "none"
      ? blurIn(A.btnT0 + 0.06, 0.3)
      : { opacity: 1, filter: undefined as string | undefined, p: 1 };
  const btnHide = A.btn === "none" && A.btnPrev !== "none" ? blurOut(A.btnT0, 0.16) : null;
  const defsNow =
    btnVisSet !== "none"
      ? btnDefs(btnVisSet, L)
      : A.btnPrev !== "none"
        ? btnDefs(A.btnPrev, L)
        : btnDefs("run", L);
  const defsPrev =
    A.btnPrev !== "none" && A.btn !== "none" && A.btnPrev !== A.btn ? btnDefs(A.btnPrev, L) : null;
  const colP = still ? 1 : easeOut(clamp01((t - A.btnColT0) / 0.28));
  const w1 = A.w1.get(t, still);
  const w2 = A.w2.get(t, still);
  const btnTop = H - BOTTOM - BTN_H;
  const buttonsLive = A.btn !== "none";

  const renderBtn = (i: 0 | 1, left: number, w: number) => {
    const d = defsNow[i];
    const [bg, fg] = variantCols(d.variant);
    const fromBg = A.btnFrom[i * 2];
    const fromFg = A.btnFrom[i * 2 + 1];
    const fill = fromBg ? mixColor(fromBg, bg, colP) : bg;
    const ink = fromFg ? mixColor(fromFg, fg, colP) : fg;
    const prev = defsPrev ? defsPrev[i] : null;
    const swapIn = prev && prev.key !== d.key ? blurIn(A.btnT0 + 0.05, 0.24) : null;
    const swapOut = prev && prev.key !== d.key ? blurOut(A.btnT0, 0.13) : null;
    const content = (
      def: typeof d,
      col: string,
      st?: { opacity: number; filter?: string | undefined },
    ) => (
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          height: "100%",
          display: "flex",
          alignItems: "center",
          whiteSpace: "nowrap",
          opacity: st ? st.opacity : 1,
          filter: st?.filter,
        }}
      >
        <span
          style={{
            position: "absolute",
            left: u(BTN_ICON_L),
            top: "50%",
            transform: "translateY(-50%)",
          }}
        >
          <Glyph
            name={def.icon}
            size={
              def.icon === "pause" || def.icon === "stop" || def.icon === "play"
                ? 9.5
                : def.icon === "refresh"
                  ? 11.5
                  : 10.5
            }
            color={col}
            weight={def.icon === "pause" ? 3 : def.icon === "play" ? 1.6 : 2.4}
            fill={def.icon === "play"}
          />
        </span>
        <span style={{ position: "absolute", left: u(BTN_TEXT_L) }}>
          <span style={{ fontSize: TXT }}>{def.label}</span>
        </span>
      </span>
    );
    return (
      <button
        type="button"
        key={i}
        className={`${cls}-btn`}
        tabIndex={buttonsLive ? 0 : -1}
        aria-hidden={buttonsLive ? undefined : true}
        aria-label={d.label}
        onClick={() => buttonsLive && press(d.key)}
        style={{
          position: "absolute",
          left: u(left),
          top: 0,
          width: u(w),
          height: u(BTN_H),
          padding: 0,
          margin: 0,
          border: "none",
          borderRadius: u(BTN_H / 2),
          background: fill,
          color: ink,
          font: "inherit",
          fontWeight: 600,
          fontSize: "1em",
          cursor: buttonsLive ? "pointer" : "default",
          overflow: "hidden",
          WebkitTapHighlightColor: "transparent",
        }}
      >
        {prev && swapOut ? content(prev, ink, swapOut) : null}
        {content(d, ink, swapIn ?? undefined)}
      </button>
    );
  };

  const rowsNow = A.rows;

  return (
    // biome-ignore lint/a11y/useSemanticElements: the card groups independent run controls and status, not form fields.
    <div
      ref={rootRef}
      className={className}
      role="group"
      aria-label={title}
      style={{
        position: "relative",
        width: "100%",
        height: fit ? "100%" : (reserveHeight ? maxH : H) * s,
        minHeight: fit ? 360 : undefined,
        fontFamily: font,
        ...style,
      }}
    >
      <style>{`
        .${cls}-btn:focus-visible { outline: ${u(2)} solid ${color}; outline-offset: ${u(2)}; }
        .${cls}-btn:active { transform: scale(0.96); }
        .${cls}-btn { transition: transform 0.18s cubic-bezier(.3,1.4,.6,1); }
        .${cls}-head:focus-visible { outline: ${u(2)} solid ${color}; outline-offset: ${u(2)}; }
        .${cls}-sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; padding: 0; }
      `}</style>

      {/* hidden measurer for button labels */}
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          position: "absolute",
          visibility: "hidden",
          pointerEvents: "none",
          fontSize: fontPx * 0.865,
          fontWeight: 600,
          whiteSpace: "nowrap",
          left: 0,
          top: 0,
        }}
      >
        {[L.pause, L.resume, L.stop, L.allow, L.deny, L.review, L.rerun].map((l) => (
          <span key={l} data-k={`l:${l}`} style={{ display: "inline-block" }}>
            {l}
          </span>
        ))}
      </div>

      <div
        style={{
          position: "absolute",
          left: cardLeft,
          top: cardTop,
          fontSize: fontPx,
          lineHeight: 1.25,
          color,
        }}
      >
        <div
          style={{
            position: "relative",
            width: u(CARD_W),
            height: u(H),
            borderRadius: u(19.5),
            background,
            boxShadow: `0 0 0 ${u(0.8)} ${border}, 0 ${u(4)} ${u(14)} rgba(40, 32, 20, 0.09), 0 ${u(1)} ${u(3)} rgba(40, 32, 20, 0.05)`,
            overflow: "hidden",
            WebkitFontSmoothing: "antialiased",
          }}
        >
          {/* log rows (under the header, so a finished title slides out from beneath it) */}
          <ol aria-label="Finished steps" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {rowsNow.map((r) => {
              const y = r.y.get(t, still);
              const v = still ? 0 : Math.abs(r.y.vel(t));
              const age = t - r.t0;
              let rowOpacity = 1;
              let rowFilter: string | undefined;
              let detail = 1;
              let weight = 400;
              if (r.fromHead && !still) {
                detail = easeOut(clamp01((age - 0.26) / 0.22));
                const wp = clamp01((age - 0.3) / 0.16);
                weight =
                  age < 0.24
                    ? 560
                    : age < 0.3
                      ? 560 + 80 * clamp01((age - 0.24) / 0.06)
                      : 640 - 240 * easeOut(wp);
                const mb = age < 0.25 ? Math.min(0.05, v / 2600) : 0;
                if (mb > 0.008) rowFilter = `blur(${mb.toFixed(3)}em)`;
              } else if (!still) {
                const p = easeOut(clamp01(age / 0.3));
                rowOpacity = p;
                if (p < 1) rowFilter = `blur(${((1 - p) * 0.34).toFixed(3)}em)`;
              }
              if (r.removeT !== null) {
                const p = still ? 1 : easeOut(clamp01((t - r.removeT) / 0.22));
                rowOpacity *= 1 - p;
                if (p > 0) rowFilter = `blur(${(p * 0.34).toFixed(3)}em)`;
              }
              const durTxt = fmtDur(r.item.dur, r.item.state, L.skipped);
              return (
                <li
                  key={r.item.id}
                  aria-hidden={r.removeT !== null ? true : undefined}
                  aria-label={`${r.item.title}, ${r.item.state === "skipped" ? "skipped" : r.item.state === "failed" ? "failed" : "done"}${r.item.dur != null && r.item.state !== "skipped" ? ` in ${r.item.dur.toFixed(1)} seconds` : ""}`}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: u(y),
                    width: u(CARD_W),
                    height: u(ROW_H),
                    opacity: rowOpacity,
                    filter: rowFilter,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: u(ICON_X - 5.5),
                      top: "50%",
                      marginTop: u(-5.5),
                      opacity: detail,
                      filter: detail < 1 ? `blur(${((1 - detail) * 0.3).toFixed(3)}em)` : undefined,
                    }}
                  >
                    {r.item.icon !== "none" ? (
                      <Glyph
                        name={r.item.state === "failed" ? "x" : r.item.icon}
                        size={11}
                        color={iconColor}
                        weight={2}
                      />
                    ) : null}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: u(TEXT_X),
                      right: u(RIGHT_X + 34),
                      top: 0,
                      height: "100%",
                      display: "flex",
                      alignItems: "center",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      fontWeight: weight,
                      color,
                      opacity: r.item.state === "skipped" ? 0.55 : 1,
                    }}
                  >
                    <span style={{ fontSize: TXT }}>{r.item.title}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      right: u(RIGHT_X),
                      top: 0,
                      height: "100%",
                      display: "flex",
                      alignItems: "center",
                      color: muted,
                      fontVariantNumeric: "tabular-nums",
                      opacity: detail,
                      filter: detail < 1 ? `blur(${((1 - detail) * 0.3).toFixed(3)}em)` : undefined,
                    }}
                  >
                    <span style={{ fontSize: TXT }}>{durTxt}</span>
                  </span>
                </li>
              );
            })}
          </ol>

          {/* header */}
          <div
            className={`${cls}-head`}
            {...(canStart
              ? {
                  role: "button",
                  tabIndex: 0,
                  "aria-label": `${L.idle}. Start the run`,
                  onClick: startRun,
                  onKeyDown: (ev: React.KeyboardEvent) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      startRun();
                    }
                  },
                }
              : {})}
            style={{
              position: "absolute",
              left: u(inset),
              top: u(inset),
              width: u(headW),
              height: u(HEAD_H),
              borderRadius: u(HEAD_H / 2),
              background: headFill,
              overflow: "hidden",
              cursor: canStart ? "pointer" : "default",
            }}
          >
            {/* sheen across the finished header */}
            {sheenP > 0 && sheenP < 1 ? (
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  width: "30%",
                  left: `${-34 + (0.3 * sheenP + 0.7 * easeInOut(sheenP)) * 140}%`,
                  transform: "skewX(-14deg)",
                  background:
                    "linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.55) 50%, rgba(255, 255, 255, 0) 100%)", // ls:keep
                  pointerEvents: "none",
                }}
              />
            ) : null}
            {/* icon */}
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                left: u(ICON_X - inset - 6),
                top: "50%",
                width: u(12),
                height: u(12),
                marginTop: u(-6),
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {A.iconPrev && iconP < 1 ? (
                <span
                  style={{
                    position: "absolute",
                    opacity: 1 - easeOut(iconP),
                    filter: `blur(${(easeOut(iconP) * 0.25).toFixed(3)}em)`,
                    transform: `scale(${1 - 0.25 * easeOut(iconP)})`,
                  }}
                >
                  {headIcon(A.iconPrev)}
                </span>
              ) : null}
              <span
                style={{
                  position: "absolute",
                  opacity: A.iconPrev ? easeOut(iconP) : 1,
                  filter:
                    A.iconPrev && iconP < 1
                      ? `blur(${((1 - easeOut(iconP)) * 0.25).toFixed(3)}em)`
                      : undefined,
                  transform:
                    A.iconPrev && iconP < 1 ? `scale(${0.75 + 0.25 * easeOut(iconP)})` : undefined,
                }}
              >
                {headIcon(A.iconKind)}
              </span>
            </span>
            {/* title(s) */}
            {A.titles.map((ti) => {
              if (ti.out !== null && (ti.gone || t - ti.out > 0.2)) return null;
              const st = ti.out !== null ? blurOut(ti.out) : { opacity: 1, filter: undefined };
              return (
                <span
                  key={`${ti.key}:${ti.t0}`}
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    left: u(TEXT_X - inset),
                    right: u(RIGHT_X - inset + 34),
                    top: 0,
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    fontWeight: ti.kind === "idle" ? 500 : 600,
                    color: textCol(ti.kind),
                    opacity: st.opacity,
                    filter: st.filter,
                  }}
                >
                  <span style={{ whiteSpace: "pre", fontSize: TXT }}>
                    <BlurText text={ti.text} t0={ti.t0} t={t} still={still} />
                  </span>
                </span>
              );
            })}
            {/* timer */}
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                right: u(RIGHT_X - inset),
                top: 0,
                height: "100%",
                display: "flex",
                alignItems: "center",
                color: timerCol,
                opacity: A.headKind === "done" ? 0.86 : 1,
                fontVariantNumeric: "tabular-nums",
                whiteSpace: "pre",
              }}
            >
              <span style={{ fontSize: TXT }}>
                {A.timer.map((d, i) => {
                  const p = still ? 1 : easeOut(clamp01((t - d.t0) / 0.3));
                  if (p >= 1)
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: digit position is the animation identity.
                      <span key={i} style={{ display: "inline-block" }}>
                        {d.ch}
                      </span>
                    );
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: digit position is the animation identity.
                    <span key={i} style={{ display: "inline-block", position: "relative" }}>
                      <span
                        style={{
                          display: "inline-block",
                          opacity: p,
                          transform: `translateY(${((1 - p) * 0.55).toFixed(3)}em)`,
                          filter: `blur(${((1 - p) * 0.12).toFixed(3)}em)`,
                        }}
                      >
                        {d.ch}
                      </span>
                      <span
                        style={{
                          position: "absolute",
                          left: 0,
                          top: 0,
                          opacity: 1 - p,
                          transform: `translateY(${(-p * 0.55).toFixed(3)}em)`,
                          filter: `blur(${(p * 0.12).toFixed(3)}em)`,
                        }}
                      >
                        {d.prev}
                      </span>
                    </span>
                  );
                })}
              </span>
            </span>
          </div>

          {/* buttons */}
          <div
            style={{
              position: "absolute",
              left: 0,
              top: u(btnTop),
              width: "100%",
              height: u(BTN_H),
              opacity: btnHide ? btnHide.opacity : A.btn === "none" ? 0 : btnAppear.opacity,
              filter: btnHide ? btnHide.filter : A.btn === "none" ? undefined : btnAppear.filter,
              pointerEvents: buttonsLive ? "auto" : "none",
              visibility:
                A.btn === "none" && (!btnHide || btnHide.opacity <= 0) ? "hidden" : "visible",
            }}
          >
            {renderBtn(0, PAD, w1)}
            {renderBtn(1, PAD + w1 + BTN_GAP, w2)}
          </div>
        </div>
      </div>

      <div className={`${cls}-sr`} role="status" aria-live="polite">
        {liveText}
      </div>
    </div>
  );
}

export default RunCard;
