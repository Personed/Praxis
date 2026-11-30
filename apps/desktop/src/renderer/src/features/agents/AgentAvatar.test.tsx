// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_FACE_SEEDS } from "../../../../shared/agent-avatar-seeds";
import {
  AGENT_AVATAR_COLORS,
  AGENT_AVATAR_FACES,
  AGENT_AVATAR_SHAPES,
} from "../../../../shared/contracts";
import { AgentAvatar } from "./AgentAvatar";
import {
  AGENT_AVATAR_ARCHIVED_FILL,
  AGENT_AVATAR_EYE_DARK,
  AGENT_AVATAR_EYE_LIGHT,
  AGENT_AVATAR_FACE_PROFILES,
  AGENT_AVATAR_FILL,
  AGENT_AVATAR_ROUNDNESS,
  agentAvatarDrawnFace,
  agentAvatarPresentation,
  agentAvatarState,
  memberAvatar,
} from "./agentAvatarModel";
import { boopFaceLook } from "./boopFaceAdapter";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const wrapper = () => screen.getByTestId("agent-avatar");
const face = () =>
  screen.getByTestId("agent-avatar-boopface") as HTMLElement & {
    getHeadRoundness(): number;
  };

describe("AgentAvatar BoopFace adapter", () => {
  it("renders a registered <boop-face> element", () => {
    render(<AgentAvatar color="blue" face="happy" />);
    expect(customElements.get("boop-face")).toBeDefined();
    expect(face().tagName.toLowerCase()).toBe("boop-face");
    expect(face().className).toContain("pointer-events-none");
  });

  it("passes each Modus palette fill as the head color, with contrasting eyes", () => {
    for (const color of AGENT_AVATAR_COLORS) {
      const { unmount } = render(<AgentAvatar color={color} face="happy" />);
      expect(face().getAttribute("color")).toBe(AGENT_AVATAR_FILL[color]);
      const light = ["slate", "navy", "grape"].includes(color);
      expect(face().getAttribute("eye-color")).toBe(
        light ? AGENT_AVATAR_EYE_LIGHT : AGENT_AVATAR_EYE_DARK,
      );
      unmount();
    }
  });

  it("maps every persisted shape to a distinct head roundness", () => {
    expect(Object.keys(AGENT_AVATAR_ROUNDNESS).sort()).toEqual([...AGENT_AVATAR_SHAPES].sort());
    expect(new Set(Object.values(AGENT_AVATAR_ROUNDNESS)).size).toBe(AGENT_AVATAR_SHAPES.length);
    for (const shape of AGENT_AVATAR_SHAPES) {
      const { unmount } = render(<AgentAvatar color="blue" face="happy" shape={shape} />);
      expect(face().getHeadRoundness()).toBe(AGENT_AVATAR_ROUNDNESS[shape]);
      unmount();
    }
  });

  it("gives every persisted face a BoopFace profile", () => {
    expect(Object.keys(AGENT_AVATAR_FACE_PROFILES)).toEqual([...AGENT_AVATAR_FACES]);
    const expressions = Object.values(AGENT_AVATAR_FACE_PROFILES).map((p) => p.expression);
    expect(new Set(expressions).size).toBe(AGENT_AVATAR_FACES.length);
    render(<AgentAvatar color="blue" face="focused" />);
    expect(face().getAttribute("eye-style")).toBe("sharp");
    expect(face().getAttribute("idle-gaze")).toBe("false");
  });

  it("draws a picker seed's face, otherwise the stored face", () => {
    expect(agentAvatarDrawnFace("happy", AGENT_FACE_SEEDS.wink)).toBe("wink");
    expect(agentAvatarDrawnFace("calm", "agent-1")).toBe("calm");
    expect(agentAvatarDrawnFace("calm", null)).toBe("calm");
    render(<AgentAvatar color="blue" face="happy" seed={AGENT_FACE_SEEDS.focused} />);
    expect(wrapper().dataset.face).toBe("happy");
    expect(wrapper().dataset.drawnFace).toBe("focused");
    expect(face().getAttribute("eye-style")).toBe("sharp");
  });

  it("maps activity to BoopFace states and plays the face signature when idle", () => {
    const proto = customElements.get("boop-face")?.prototype as Record<string, unknown>;
    const play = vi.spyOn(proto as never, "play" as never);
    const wait = vi.spyOn(proto as never, "startWaiting" as never);
    const input = vi.spyOn(proto as never, "input" as never);
    const sleep = vi.spyOn(proto as never, "sleep" as never);
    const view = render(<AgentAvatar color="green" face="wink" state="idle" />);
    expect(play).toHaveBeenCalledWith("wink");
    const element = face();
    view.rerender(<AgentAvatar color="green" face="wink" state="working" />);
    expect(face()).toBe(element);
    expect(wait).toHaveBeenCalledWith({ variant: "spin" });
    view.rerender(<AgentAvatar color="green" face="wink" state="waiting" />);
    expect(input).toHaveBeenCalledWith(true);
    view.rerender(<AgentAvatar color="green" face="wink" state="archived" />);
    expect(sleep).toHaveBeenCalled();
    expect(face().getAttribute("color")).toBe(AGENT_AVATAR_ARCHIVED_FILL);
    expect(face().getAttribute("wake-on")).toBe("manual");
  });

  it("pauses motion when animation is disabled or archived", () => {
    const proto = customElements.get("boop-face")?.prototype as Record<string, unknown>;
    const play = vi.spyOn(proto as never, "play" as never);
    const { rerender } = render(<AgentAvatar animated={false} color="teal" face="calm" />);
    expect(wrapper().dataset.animated).toBe("false");
    expect(wrapper().dataset.paused).toBe("true");
    expect(face().getAttribute("motion")).toBe("reduce");
    expect(play).not.toHaveBeenCalled();
    rerender(<AgentAvatar color="teal" face="calm" state="archived" />);
    expect(wrapper().dataset.paused).toBe("true");
    expect(face().getAttribute("motion")).toBe("reduce");
    rerender(<AgentAvatar color="teal" face="calm" />);
    expect(face().getAttribute("motion")).toBe("auto");
  });

  it("keeps small avatars quiet and non-interactive; previews get the antenna", () => {
    render(<AgentAvatar color="coral" face="bright" size={20} />);
    expect(face().getAttribute("antenna")).toBe("false");
    for (const name of ["petting", "press-squeeze", "antenna-drag"]) {
      expect(face().getAttribute(name)).toBe("false");
    }
    cleanup();
    render(<AgentAvatar color="coral" face="bright" size={64} />);
    expect(face().hasAttribute("antenna")).toBe(false);
  });

  it("only lets the sleepy face doze off while idle", () => {
    const presentation = agentAvatarPresentation("blue", "circle", "idle", true);
    expect(boopFaceLook(presentation, AGENT_AVATAR_FACE_PROFILES.sleepy, 20).autoSleepMs).toBe(
      15000,
    );
    expect(boopFaceLook(presentation, AGENT_AVATAR_FACE_PROFILES.happy, 20).autoSleepMs).toBe(0);
    const working = agentAvatarPresentation("blue", "circle", "working", true);
    expect(boopFaceLook(working, AGENT_AVATAR_FACE_PROFILES.sleepy, 20).autoSleepMs).toBe(0);
  });

  it("keeps requested dimensions, class names, and data attributes on the wrapper", () => {
    for (const size of [16, 20, 24, 48, 64] as const) {
      const { unmount } = render(
        <AgentAvatar className="custom-avatar" color="coral" face="bright" size={size} />,
      );
      expect(wrapper().style.width).toBe(`${size}px`);
      expect(wrapper().style.height).toBe(`${size}px`);
      expect(wrapper().className).toContain("custom-avatar");
      expect(face().getAttribute("size")).toBe(String(size));
      expect(wrapper().dataset.color).toBe("coral");
      unmount();
    }
  });

  it("preserves decorative and named-image semantics on the wrapper", () => {
    const { rerender } = render(<AgentAvatar color="teal" face="calm" />);
    expect(wrapper().getAttribute("aria-hidden")).toBe("true");
    rerender(<AgentAvatar color="teal" face="calm" label="Ana" />);
    expect(screen.getByRole("img", { name: "Ana" })).toBe(wrapper());
  });
});

describe("agentAvatarModel", () => {
  it("projects color, shape, state and animation into the presentation", () => {
    expect(agentAvatarPresentation("blue", "circle", "idle", true)).toEqual({
      fill: AGENT_AVATAR_FILL.blue,
      eyeColor: AGENT_AVATAR_EYE_DARK,
      roundness: 100,
      state: "idle",
      paused: false,
    });
    expect(agentAvatarPresentation("navy", "triangle", "archived", true)).toEqual({
      fill: AGENT_AVATAR_ARCHIVED_FILL,
      eyeColor: AGENT_AVATAR_EYE_DARK,
      roundness: 10,
      state: "archived",
      paused: true,
    });
    expect(agentAvatarPresentation("blue", "circle", "idle", false).paused).toBe(true);
  });

  it("keeps the stored face and profile values", () => {
    expect(
      memberAvatar({
        agentId: "a",
        avatarFace: "wink",
        avatarColor: "lime",
        avatarShape: "hexagon",
      }),
    ).toEqual({ face: "wink", color: "lime", shape: "hexagon", seed: "a" });
  });

  it("prefers archived status and otherwise preserves activity states", () => {
    expect(agentAvatarState(undefined, false)).toBe("idle");
    expect(agentAvatarState("working", false)).toBe("working");
    expect(agentAvatarState("waiting", false)).toBe("waiting");
    expect(agentAvatarState("waiting", true)).toBe("archived");
  });
});
