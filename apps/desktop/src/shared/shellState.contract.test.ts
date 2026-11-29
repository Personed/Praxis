import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clampLine } from "../renderer/src/components/code/lineFlash";
import { questionPromptDisplay } from "../renderer/src/components/question/questionPromptText";
import {
  closeSettingsNavigation,
  INITIAL_PRIMARY_NAVIGATION,
  isSessionConversationVisible,
  navigatePrimary,
  normalizePrimaryDestination,
  type PrimaryNavigationState,
  restorePrimaryNavigation,
} from "../renderer/src/components/shell/navigation-state";
import { moveSessionBefore, orderSessions } from "../renderer/src/components/sidebar-session-order";
import { settingsText } from "./settings-text";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/shell-state.cases.json"), "utf8"),
) as Fixture;

describe("shell state shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(46));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        value?: unknown;
        destination?: "direct-messages" | "automations" | "settings";
        activeSessionId?: string | null;
        sessionId?: string;
        current?: PrimaryNavigationState;
        restored?: { settingsOpen: boolean; activeSessionId?: string | null };
        sessions?: { id: string; label?: string }[];
        order?: string[];
        ids?: string[];
        source?: string;
        before?: string | null;
        line?: number;
        lineCount?: number;
        question?: Parameters<typeof questionPromptDisplay>[0];
        label?: string;
        locale?: string | null;
      };
      const actual: unknown =
        testCase.operation === "normalize"
          ? normalizePrimaryDestination(input.value)
          : testCase.operation === "visible"
            ? isSessionConversationVisible(
                input.destination ?? "direct-messages",
                input.activeSessionId ?? undefined,
                input.sessionId ?? "",
              )
            : testCase.operation === "initial"
              ? INITIAL_PRIMARY_NAVIGATION
              : testCase.operation === "navigate"
                ? navigatePrimary(
                    input.current ?? INITIAL_PRIMARY_NAVIGATION,
                    input.destination ?? "settings",
                  )
                : testCase.operation === "close"
                  ? closeSettingsNavigation(input.current ?? INITIAL_PRIMARY_NAVIGATION)
                  : testCase.operation === "restore"
                    ? restorePrimaryNavigation(
                        input.current ?? INITIAL_PRIMARY_NAVIGATION,
                        input.restored ?? { settingsOpen: false },
                      )
                    : testCase.operation === "orderSessions"
                      ? orderSessions(input.sessions ?? [], input.order ?? [])
                      : testCase.operation === "moveBefore"
                        ? moveSessionBefore(
                            input.ids ?? [],
                            input.source ?? "",
                            input.before ?? undefined,
                          )
                        : testCase.operation === "clamp"
                          ? clampLine(input.line ?? 1, input.lineCount ?? 1)
                          : testCase.operation === "questionDisplay"
                            ? (() => {
                                const t = ((key: Parameters<typeof settingsText>[0]) =>
                                  settingsText(key, input.locale)) as Parameters<
                                  typeof questionPromptDisplay
                                >[1];
                                const display = questionPromptDisplay(
                                  input.question ?? { id: "", header: "" },
                                  t,
                                );
                                return { header: display.header, detail: display.detail ?? null };
                              })()
                            : (() => {
                                const question = input.question ?? { id: "", header: "" };
                                const t = ((key: Parameters<typeof settingsText>[0]) =>
                                  settingsText(key, input.locale)) as Parameters<
                                  typeof questionPromptDisplay
                                >[1];
                                return questionPromptDisplay(question, t).optionLabel(
                                  input.label ?? "",
                                );
                              })();
      expect(actual).toEqual(testCase.expected);
    });
  }
});
