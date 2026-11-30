// The smallest BoopFace build (no skins): registers <boop-face>.
import "boopface/lite";
import type { BoopFace, BoopFaceAction } from "boopface/lite";
import type { DetailedHTMLProps, HTMLAttributes } from "react";
import type {
  AgentAvatarExpression,
  AgentAvatarFaceProfile,
  AgentAvatarPresentation,
  AgentAvatarState,
} from "./agentAvatarModel";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "boop-face": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

/** Every face signature must be a real BoopFace action. */
const _expressionsAreActions: AgentAvatarExpression extends BoopFaceAction ? true : never = true;
void _expressionsAreActions;

/** Avatars this small are chips and rows: no antenna, eyes do not follow the pointer. */
const DETAILED_MIN_SIZE = 48;

/** Everything about the element's look, applied as attributes and setters. */
export type BoopFaceLook = {
  size: number;
  color: string;
  eyeColor: string;
  eyeStyle: "round" | "sharp";
  roundness: number;
  idleGaze: boolean;
  autoSleepMs: number;
  antenna: boolean;
  pointerFollow: boolean;
  reduceMotion: boolean;
  wakeOn: "activity" | "manual";
};

export function boopFaceLook(
  presentation: AgentAvatarPresentation,
  profile: AgentAvatarFaceProfile,
  size: number,
): BoopFaceLook {
  const detailed = size >= DETAILED_MIN_SIZE;
  const { paused } = presentation;
  return {
    size,
    color: presentation.fill,
    eyeColor: presentation.eyeColor,
    eyeStyle: profile.eyeStyle,
    roundness: presentation.roundness,
    idleGaze: profile.idleGaze && !paused,
    autoSleepMs: paused || presentation.state !== "idle" ? 0 : profile.autoSleepMs,
    antenna: detailed,
    pointerFollow: detailed && !paused,
    reduceMotion: paused,
    wakeOn: presentation.state === "archived" ? "manual" : "activity",
  };
}

function setAttribute(element: HTMLElement, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Applies a look; avatars are never interactive (they sit inside buttons and rows). */
export function applyBoopFaceLook(element: BoopFace, look: BoopFaceLook): void {
  setAttribute(element, "size", String(look.size));
  setAttribute(element, "color", look.color);
  setAttribute(element, "eye-color", look.eyeColor);
  setAttribute(element, "eye-style", look.eyeStyle === "sharp" ? "sharp" : null);
  setAttribute(element, "antenna", look.antenna ? null : "false");
  setAttribute(element, "auto-sleep", String(look.autoSleepMs));
  setAttribute(element, "motion", look.reduceMotion ? "reduce" : "auto");
  setAttribute(element, "wake-on", look.wakeOn);
  setAttribute(element, "idle-gaze", look.idleGaze ? "true" : "false");
  setAttribute(element, "petting", "false");
  setAttribute(element, "press-squeeze", "false");
  setAttribute(element, "antenna-drag", "false");
  element.setIdleGaze?.(look.idleGaze);
  element.setPetting?.(false);
  element.setPressSqueeze?.(false);
  element.setAntennaDrag?.(false);
  element.setPointerFollow?.(look.pointerFollow);
  element.setHeadRoundness?.(look.roundness);
}

function settle(result: unknown): void {
  if (result instanceof Promise) result.catch(() => undefined);
}

/**
 * Shows an agent state: working waits (spinning eyes), waiting for you shows
 * the input cursor, archived sleeps, idle plays the face's signature once
 * (not when paused) and settles.
 */
export function applyBoopFaceState(
  element: BoopFace,
  state: AgentAvatarState,
  expression: AgentAvatarExpression,
  paused: boolean,
): void {
  if (state === "working") settle(element.startWaiting({ variant: "spin" }));
  else if (state === "waiting") settle(element.input(true));
  else if (state === "archived") settle(element.sleep());
  else {
    element.reset();
    if (!paused) settle(element.play(expression));
  }
}
