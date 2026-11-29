import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentAvatarSeed,
  avatarEyeIndex,
  copyAvatarSeed,
  faceForAvatarSeed,
  normalizeAvatarSeed,
} from "../../../../shared/agent-avatar-seeds";

type AvatarSeedsFixture = {
  version: number;
  cases: {
    name: string;
    operation: "eye-index" | "copy-seed" | "face-for-seed" | "normalize" | "agent-seed";
    input: never;
    expected: unknown;
  }[];
};

describe("agent avatar seeds shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agents/agent-avatar-seeds.cases.json"),
      "utf8",
    ),
  ) as AvatarSeedsFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "eye-index") {
        const input = testCase.input as unknown as { seed: string };
        expect(avatarEyeIndex(input.seed)).toBe(testCase.expected);
      } else if (testCase.operation === "copy-seed") {
        const input = testCase.input as unknown as {
          id: string;
          avatarSeed: string | null;
          random: number;
        };
        expect(
          copyAvatarSeed(
            { id: input.id, avatarSeed: input.avatarSeed ?? undefined },
            () => input.random,
          ),
        ).toBe(testCase.expected);
      } else if (testCase.operation === "face-for-seed") {
        const input = testCase.input as unknown as { seed: string | null };
        expect(faceForAvatarSeed(input.seed) ?? null).toBe(testCase.expected);
      } else if (testCase.operation === "normalize") {
        const input = testCase.input as unknown as { value: string | null };
        let actual: { value: string | null } | { error: string };
        try {
          actual = { value: normalizeAvatarSeed(input.value) };
        } catch (error) {
          actual = { error: error instanceof Error ? error.message : String(error) };
        }
        expect(actual).toEqual(testCase.expected);
      } else {
        const input = testCase.input as unknown as { id: string; avatarSeed: string | null };
        expect(agentAvatarSeed({ id: input.id, avatarSeed: input.avatarSeed ?? undefined })).toBe(
          testCase.expected,
        );
      }
    });
  }
});
