import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_TOOL_NAMES,
  GROUP_MEMBER_TOOL_NAMES,
  getBuiltinToolUiMeta,
  getMcpToolUiMeta,
  getToolUiMeta,
  isGoalToolName,
  isMcpToolName,
  type ToolCatalogEntry,
  type ToolProfileName,
  toolNamesForProfile,
  toolRenderKind,
} from "./tools";

type Fixture = {
  cases: { name: string; operation: string; input: Record<string, unknown>; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/tool-catalog.cases.json"), "utf8"),
) as Fixture;

describe("tool catalog shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(68));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        catalog?: ToolCatalogEntry[];
        profile?: ToolProfileName;
        name?: string;
      };
      const name = input.name ?? "";
      const actual: unknown =
        testCase.operation === "namesForProfile"
          ? toolNamesForProfile(input.catalog ?? [], input.profile ?? "chat")
          : testCase.operation === "builtinUi"
            ? (getBuiltinToolUiMeta(name) ?? null)
            : testCase.operation === "isGoal"
              ? isGoalToolName(name)
              : testCase.operation === "isMcp"
                ? isMcpToolName(name)
                : testCase.operation === "mcpUi"
                  ? getMcpToolUiMeta(name)
                  : testCase.operation === "toolUi"
                    ? (getToolUiMeta(name) ?? null)
                    : testCase.operation === "renderKind"
                      ? toolRenderKind(name)
                      : testCase.operation === "builtinNames"
                        ? [...BUILTIN_TOOL_NAMES]
                        : [...GROUP_MEMBER_TOOL_NAMES];
      expect(actual).toEqual(testCase.expected);
    });
  }
});
