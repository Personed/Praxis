import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_ROLES,
  capabilitiesForRole,
  derivedRoleId,
  describeCapabilities,
  effectiveCapabilities,
  hasCustomWorkTypes,
  roleIdForLabel,
} from "./agent-roles";
import {
  AGENT_FALLBACK_INSTRUCTIONS,
  AGENT_FALLBACK_ROLE,
  AGENT_GENERATED_INSTRUCTIONS_MAX_CHARS,
  AGENT_GENERATED_ROLE_MAX_CHARS,
  AGENT_GENERATION_WARNING,
  AGENT_TEMPLATES,
  getAgentTemplate,
} from "./agent-templates";
import { allocateUniqueGroupAvatarShapes } from "./group-avatar-shapes";
import {
  GROUP_CAPABILITY_IDS,
  GROUP_SUPPORTED_TASK_KINDS,
  normalizeGroupMemberCapabilities,
} from "./group-capabilities";
import type { GroupTaskKind } from "./group-work-state";

type Fixture = {
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../ui-contracts/agent/agent-roles.cases.json"), "utf8"),
) as Fixture;

function capture(fn: () => unknown): unknown {
  try {
    return { value: fn() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function allocate(input: never): unknown {
  try {
    return [...allocateUniqueGroupAvatarShapes(input).entries()];
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

describe("agent roles shared contract", () => {
  it("uses fixture cases", () => expect(fixture.cases.length).toBe(52));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as {
        id?: string;
        label?: string | null;
        capabilities?: Parameters<typeof describeCapabilities>[0];
        role?: string;
        templateId?: string;
        capabilityIds?: string[];
        supportedTaskKinds?: GroupTaskKind[];
      };
      const actual: unknown =
        testCase.operation === "capabilityIds"
          ? [...GROUP_CAPABILITY_IDS]
          : testCase.operation === "supportedTaskKinds"
            ? [...GROUP_SUPPORTED_TASK_KINDS]
            : testCase.operation === "normalize"
              ? capture(() => normalizeGroupMemberCapabilities(input))
              : testCase.operation === "allocateShapes"
                ? allocate(testCase.input as never)
                : testCase.operation === "roles"
                  ? AGENT_ROLES.map((role) => ({ ...role }))
                  : testCase.operation === "templates"
                    ? AGENT_TEMPLATES.map((template) => ({ ...template }))
                    : testCase.operation === "template"
                      ? (getAgentTemplate(input.id ?? "") ?? null)
                      : testCase.operation === "roleCapabilities"
                        ? capabilitiesForRole(input.id as never)
                        : testCase.operation === "roleLabel"
                          ? roleIdForLabel(input.label ?? undefined)
                          : testCase.operation === "derivedRole"
                            ? derivedRoleId(input)
                            : testCase.operation === "effectiveCapabilities"
                              ? effectiveCapabilities(input)
                              : testCase.operation === "customWorkTypes"
                                ? hasCustomWorkTypes(input as never)
                                : testCase.operation === "describeCapabilities"
                                  ? describeCapabilities(
                                      input.capabilities ?? {
                                        capabilityIds: [],
                                        supportedTaskKinds: [],
                                      },
                                    )
                                  : {
                                      generatedRoleMaxChars: AGENT_GENERATED_ROLE_MAX_CHARS,
                                      generatedInstructionsMaxChars:
                                        AGENT_GENERATED_INSTRUCTIONS_MAX_CHARS,
                                      fallbackRole: AGENT_FALLBACK_ROLE,
                                      fallbackInstructions: AGENT_FALLBACK_INSTRUCTIONS,
                                      generationWarning: AGENT_GENERATION_WARNING,
                                    };
      expect(actual).toEqual(testCase.expected);
    });
  }
});
