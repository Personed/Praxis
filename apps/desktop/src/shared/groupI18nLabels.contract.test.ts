import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type GroupMemberCardTextKey,
  type GroupModelChipTextKey,
  type GroupStatusLabelKey,
  type GroupThinkingStateKey,
  groupAgentWorkingLabel,
  groupMemberCardText,
  groupModelChipText,
  groupModelCountLabel,
  groupRoomLabel,
  groupStatusLabel,
  groupWaitingForAgentLabel,
  thinkingStateKeyFromLive,
} from "./group-room-locale";

type Fixture = { cases: { name: string; operation: string; input: unknown; expected: unknown }[] };
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/group-i18n-labels.cases.json"), "utf8"),
) as Fixture;

describe("group i18n labels shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(28));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        key?: string;
        locale?: string;
        name?: string;
        names?: string[];
        count?: number;
        phase?: string;
        presenceState?: string;
        activity?: string;
        stillWorking?: boolean;
      };
      const actual =
        testCase.operation === "room"
          ? groupRoomLabel(input.key as GroupThinkingStateKey, input.locale)
          : testCase.operation === "waiting"
            ? groupWaitingForAgentLabel(input.name ?? "", input.locale)
            : testCase.operation === "working"
              ? groupAgentWorkingLabel(input.names ?? [], input.locale)
              : testCase.operation === "state"
                ? thinkingStateKeyFromLive({
                    phase: input.phase ?? "",
                    ...(input.presenceState === undefined
                      ? {}
                      : { presenceState: input.presenceState }),
                    ...(input.activity === undefined ? {} : { activity: input.activity }),
                    ...(input.stillWorking === undefined
                      ? {}
                      : { stillWorking: input.stillWorking }),
                  })
                : testCase.operation === "status"
                  ? groupStatusLabel(input.key as GroupStatusLabelKey, input.locale)
                  : testCase.operation === "member"
                    ? groupMemberCardText(input.key as GroupMemberCardTextKey, input.locale)
                    : testCase.operation === "chip"
                      ? groupModelChipText(input.key as GroupModelChipTextKey, input.locale)
                      : groupModelCountLabel(input.count ?? 0, input.locale);
      expect(actual).toEqual(testCase.expected);
    });
  }
});
