import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentAvatarForId } from "../../../../shared/agent-templates";
import type {
  AgentAvatarColor,
  AgentAvatarShape,
  AgentGroupMember,
} from "../../../../shared/contracts";
import {
  type AgentAvatarState,
  agentAvatarPresentation,
  agentAvatarState,
  type GroupActivityState,
  memberAvatar,
} from "./agentAvatarModel";

type AgentAvatarFixture = {
  version: number;
  cases: {
    name: string;
    operation: "derive" | "presentation" | "state" | "member";
    input: never;
    expected: unknown;
  }[];
};

describe("agent avatar shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agents/agent-avatar.cases.json"),
      "utf8",
    ),
  ) as AgentAvatarFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      if (testCase.operation === "derive") {
        const input = testCase.input as unknown as { id: string };
        expect(agentAvatarForId(input.id)).toEqual(testCase.expected);
      } else if (testCase.operation === "presentation") {
        const input = testCase.input as unknown as {
          color: AgentAvatarColor;
          shape: AgentAvatarShape;
          state: AgentAvatarState;
          animated: boolean;
        };
        expect(
          agentAvatarPresentation(input.color, input.shape, input.state, input.animated),
        ).toEqual(testCase.expected);
      } else if (testCase.operation === "state") {
        const input = testCase.input as unknown as {
          activity: GroupActivityState | null;
          archived: boolean;
        };
        expect(agentAvatarState(input.activity ?? undefined, input.archived)).toBe(
          testCase.expected,
        );
      } else {
        const input = testCase.input as unknown as {
          member: Pick<
            AgentGroupMember,
            "agentId" | "avatarFace" | "avatarColor" | "avatarShape" | "avatarSeed"
          >;
        };
        expect(memberAvatar(input.member)).toEqual(testCase.expected);
      }
    });
  }
});
