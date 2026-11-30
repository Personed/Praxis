import type { BoopFace } from "boopface/lite";
import { useEffect, useLayoutEffect, useRef } from "react";
import type {
  AgentAvatarColor,
  AgentAvatarFace,
  AgentAvatarShape,
} from "../../../../shared/contracts";
import { cn } from "../../lib/cn";
import {
  AGENT_AVATAR_FACE_PROFILES,
  type AgentAvatarSize,
  type AgentAvatarState,
  agentAvatarDrawnFace,
  agentAvatarPresentation,
} from "./agentAvatarModel";
import { applyBoopFaceLook, applyBoopFaceState, boopFaceLook } from "./boopFaceAdapter";

export type AgentAvatarProps = {
  face: AgentAvatarFace;
  color: AgentAvatarColor;
  shape?: AgentAvatarShape;
  size?: AgentAvatarSize;
  state?: AgentAvatarState;
  /** The agent's avatar seed; a picker seed picks the face drawn (as the agents store saves it). */
  seed?: string;
  /** Accessible name; without it the avatar is decorative (the name is next to it). */
  label?: string;
  /** false: keep the state appearance but pause animation. */
  animated?: boolean;
  className?: string;
};

/** Stable Modus wrapper around the BoopFace avatar renderer. */
export function AgentAvatar({
  face,
  color,
  shape = "circle",
  size = 20,
  state = "idle",
  seed = face,
  label,
  animated = true,
  className,
}: AgentAvatarProps) {
  const ref = useRef<HTMLElement>(null);
  const drawnFace = agentAvatarDrawnFace(face, seed);
  const profile = AGENT_AVATAR_FACE_PROFILES[drawnFace];
  const presentation = agentAvatarPresentation(color, shape, state, animated);
  const look = boopFaceLook(presentation, profile, size);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the look's primitive fields are the dependencies
  useLayoutEffect(() => {
    if (ref.current) applyBoopFaceLook(ref.current as BoopFace, look);
  }, [
    look.size,
    look.color,
    look.eyeColor,
    look.eyeStyle,
    look.roundness,
    look.idleGaze,
    look.autoSleepMs,
    look.antenna,
    look.pointerFollow,
    look.reduceMotion,
    look.wakeOn,
  ]);

  useEffect(() => {
    if (ref.current) {
      applyBoopFaceState(
        ref.current as BoopFace,
        presentation.state,
        profile.expression,
        presentation.paused,
      );
    }
  }, [presentation.state, profile.expression, presentation.paused]);

  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      className={cn("agent-avatar inline-flex shrink-0", className)}
      data-animated={animated ? undefined : "false"}
      data-color={color}
      data-drawn-face={drawnFace}
      data-face={face}
      data-paused={presentation.paused ? "true" : undefined}
      data-seed={seed}
      data-shape={shape}
      data-size={size}
      data-state={state}
      data-testid="agent-avatar"
      style={{ width: size, height: size }}
    >
      <boop-face
        className="pointer-events-none block size-full"
        data-testid="agent-avatar-boopface"
        ref={ref}
      />
    </span>
  );
}
