import { agentAvatarSeed, faceForAvatarSeed } from "../../../../shared/agent-avatar-seeds";
import { agentAvatarForId } from "../../../../shared/agent-templates";
import type {
  AgentAvatarColor,
  AgentAvatarFace,
  AgentAvatarShape,
  AgentGroupMember,
} from "../../../../shared/contracts";
/** Agent activity state (chip / presence dot). */
export type GroupActivityState = "waiting" | "working" | "queued" | "idle";

/** What the avatar shows: idle (blink + float), working, waiting for you, archived (grey). */
export type AgentAvatarState = "idle" | "working" | "waiting" | "archived";

/** The app sizes: small metadata, message / chip, compact header, preview tiles and the dialog preview. */
export type AgentAvatarSize = 16 | 20 | 24 | 28 | 48 | 64;

/** The BoopFace head roundness (0 = square, 100 = round) drawn for each persisted silhouette. */
export const AGENT_AVATAR_ROUNDNESS: Record<AgentAvatarShape, number> = {
  circle: 100,
  blob: 90,
  capsule: 80,
  squircle: 70,
  pentagon: 60,
  roundedSquare: 50,
  shield: 40,
  hexagon: 30,
  diamond: 20,
  triangle: 10,
};

/** BoopFace expressions used as face signatures (a subset of its public actions). */
export type AgentAvatarExpression =
  | "success"
  | "observe"
  | "bored"
  | "wink"
  | "inspect"
  | "smug"
  | "affirm"
  | "bounce";

/**
 * How a persisted face is drawn with BoopFace: the expression it plays when it
 * settles idle, its eye cut, whether idle eyes glance around, and how long it
 * idles before dozing off (0: never).
 */
export type AgentAvatarFaceProfile = {
  expression: AgentAvatarExpression;
  eyeStyle: "round" | "sharp";
  idleGaze: boolean;
  autoSleepMs: number;
};

export const AGENT_AVATAR_FACE_PROFILES: Record<AgentAvatarFace, AgentAvatarFaceProfile> = {
  happy: { expression: "success", eyeStyle: "round", idleGaze: true, autoSleepMs: 0 },
  curious: { expression: "observe", eyeStyle: "round", idleGaze: true, autoSleepMs: 0 },
  sleepy: { expression: "bored", eyeStyle: "round", idleGaze: true, autoSleepMs: 15000 },
  wink: { expression: "wink", eyeStyle: "round", idleGaze: true, autoSleepMs: 0 },
  focused: { expression: "inspect", eyeStyle: "sharp", idleGaze: false, autoSleepMs: 0 },
  cheeky: { expression: "smug", eyeStyle: "round", idleGaze: true, autoSleepMs: 0 },
  calm: { expression: "affirm", eyeStyle: "round", idleGaze: false, autoSleepMs: 0 },
  bright: { expression: "bounce", eyeStyle: "round", idleGaze: true, autoSleepMs: 0 },
};

/**
 * The face drawn for an avatar: a picker seed stands for its face (as the
 * agents store saves it), any other seed (an id, a custom seed) keeps the
 * stored face.
 */
export function agentAvatarDrawnFace(face: AgentAvatarFace, seed: string | null | undefined) {
  return faceForAvatarSeed(seed) ?? face;
}

/** Eye colors: dark on the light fills, light on the dark ones. */
export const AGENT_AVATAR_EYE_DARK = "#1f1e1c";
export const AGENT_AVATAR_EYE_LIGHT = "#f8f7f4";
const LIGHT_EYE_COLORS: ReadonlySet<AgentAvatarColor> = new Set(["slate", "navy", "grape"]);

export type AgentAvatarPresentation = {
  fill: string;
  eyeColor: string;
  roundness: number;
  state: AgentAvatarState;
  paused: boolean;
};

export function agentAvatarPresentation(
  color: AgentAvatarColor,
  shape: AgentAvatarShape,
  state: AgentAvatarState,
  animated: boolean,
): AgentAvatarPresentation {
  const archived = state === "archived";
  return {
    fill: archived ? AGENT_AVATAR_ARCHIVED_FILL : AGENT_AVATAR_FILL[color],
    eyeColor:
      !archived && LIGHT_EYE_COLORS.has(color) ? AGENT_AVATAR_EYE_LIGHT : AGENT_AVATAR_EYE_DARK,
    roundness: AGENT_AVATAR_ROUNDNESS[shape],
    state,
    paused: archived || !animated,
  };
}

/**
 * Fill per palette token; archived agents use {@link AGENT_AVATAR_ARCHIVED_FILL}.
 */
export const AGENT_AVATAR_FILL: Record<AgentAvatarColor, string> = {
  red: "#f87171",
  orange: "#fb923c",
  amber: "#fbbf24",
  lime: "#a3e635",
  green: "#4ade80",
  teal: "#2dd4bf",
  sky: "#38bdf8",
  blue: "#60a5fa",
  violet: "#a78bfa",
  pink: "#f472b6",
  rose: "#fb7185",
  fuchsia: "#e879f9",
  indigo: "#818cf8",
  cyan: "#22d3ee",
  emerald: "#34d399",
  yellow: "#facc15",
  stone: "#a8a29e",
  slate: "#475569",
  coral: "#ff7f6a",
  mint: "#6ee7b7",
  grape: "#7c3aed",
  navy: "#1e3a5f",
};

/** Archived agents are drawn in this grey (and never animate). */
export const AGENT_AVATAR_ARCHIVED_FILL = "#71717a";

/**
 * A member's avatar: stored face / color / shape, or the id-derived default,
 * and its seed (`avatarSeed ?? agentId`; a picker seed picks the drawn face).
 */
export function memberAvatar(
  member: Pick<
    AgentGroupMember,
    "agentId" | "avatarFace" | "avatarColor" | "avatarShape" | "avatarSeed"
  >,
): {
  face: AgentAvatarFace;
  color: AgentAvatarColor;
  shape: AgentAvatarShape;
  seed: string;
} {
  const fallback = agentAvatarForId(member.agentId);
  return {
    seed: agentAvatarSeed({ id: member.agentId, avatarSeed: member.avatarSeed }),
    face: member.avatarFace ?? fallback.avatarFace,
    color: member.avatarColor ?? fallback.avatarColor,
    shape: member.avatarShape ?? fallback.avatarShape,
  };
}

/** The avatar state of a member: archived wins, then the room activity (waiting > working). */
export function agentAvatarState(
  activity: GroupActivityState | undefined,
  archived: boolean,
): AgentAvatarState {
  if (archived) return "archived";
  if (activity === "queued") return "idle";
  return activity ?? "idle";
}
