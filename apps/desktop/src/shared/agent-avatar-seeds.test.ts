import { describe, expect, it } from "vitest";
import {
  AGENT_AVATAR_SEED_MAX,
  AGENT_FACE_SEEDS,
  AVATAR_EYE_SET_COUNT,
  agentAvatarSeed,
  avatarEyeIndex,
  copyAvatarSeed,
  faceForAvatarSeed,
  normalizeAvatarSeed,
} from "./agent-avatar-seeds";
import { AGENT_AVATAR_FACES } from "./contracts";

/*
 * The eight face seeds keep the eye sets 0..7 (in face order) they were
 * hashed to for the legacy avatar package, so stored seeds keep their face.
 */

describe("AGENT_FACE_SEEDS", () => {
  it("has one seed per face, all valid seeds", () => {
    expect(Object.keys(AGENT_FACE_SEEDS)).toEqual([...AGENT_AVATAR_FACES]);
    for (const seed of Object.values(AGENT_FACE_SEEDS)) {
      expect(normalizeAvatarSeed(seed)).toBe(seed);
    }
    expect(new Set(Object.values(AGENT_FACE_SEEDS)).size).toBe(8);
  });

  it("maps each seed back to its face (anything else: no face)", () => {
    for (const face of AGENT_AVATAR_FACES) {
      expect(faceForAvatarSeed(AGENT_FACE_SEEDS[face])).toBe(face);
    }
    expect(faceForAvatarSeed("face-wink-30")).toBeUndefined();
    expect(faceForAvatarSeed(null)).toBeUndefined();
    expect(faceForAvatarSeed("")).toBeUndefined();
  });
});

describe("avatarEyeIndex / copyAvatarSeed", () => {
  it("avatarEyeIndex keeps the pinned eye sets", () => {
    expect(AVATAR_EYE_SET_COUNT).toBe(27);
    AGENT_AVATAR_FACES.forEach((face, index) => {
      expect(avatarEyeIndex(AGENT_FACE_SEEDS[face])).toBe(index);
    });
  });

  it("picks one of the 8 seeds, never the source's eyes (stored seed or id-derived)", () => {
    const all = Object.values(AGENT_FACE_SEEDS);
    for (const face of AGENT_AVATAR_FACES) {
      const avatarSeed = AGENT_FACE_SEEDS[face];
      for (let step = 0; step < 16; step += 1) {
        const seed = copyAvatarSeed({ id: "src", avatarSeed }, () => step / 16);
        expect(all).toContain(seed);
        expect(seed).not.toBe(avatarSeed);
      }
    }
    // random → 1 (out of range) stays in range.
    expect(all).toContain(copyAvatarSeed({ id: "src", avatarSeed: null }, () => 0.999999));
    // A legacy source whose id draws one of the 8 eye sets: that face seed is excluded.
    let id = "legacy-0";
    for (let n = 0; avatarEyeIndex(id) >= 8; n += 1) id = `legacy-${n}`;
    for (let step = 0; step < 16; step += 1) {
      expect(copyAvatarSeed({ id }, () => step / 16)).not.toBe(all[avatarEyeIndex(id)]);
    }
  });
});

describe("normalizeAvatarSeed / agentAvatarSeed", () => {
  it("trims, turns blank into null (never ''), rejects bad text", () => {
    expect(normalizeAvatarSeed("  ab_C-1  ")).toBe("ab_C-1");
    for (const blank of [undefined, null, "", "   ", "\n\t"]) {
      expect(normalizeAvatarSeed(blank)).toBeNull();
    }
    for (const bad of ["a b", "a.b", "a/b", "ü", "x".repeat(AGENT_AVATAR_SEED_MAX + 1)]) {
      expect(() => normalizeAvatarSeed(bad)).toThrow(/Invalid avatar seed/);
    }
    expect(normalizeAvatarSeed("x".repeat(AGENT_AVATAR_SEED_MAX))).toHaveLength(64);
  });

  it("draws with the stored seed, else the id", () => {
    expect(agentAvatarSeed({ id: "a-1", avatarSeed: "face-calm-40" })).toBe("face-calm-40");
    expect(agentAvatarSeed({ id: "a-1", avatarSeed: null })).toBe("a-1");
    expect(agentAvatarSeed({ id: "a-1" })).toBe("a-1");
    expect(agentAvatarSeed({ id: "a-1", avatarSeed: "" })).toBe("a-1");
  });
});
