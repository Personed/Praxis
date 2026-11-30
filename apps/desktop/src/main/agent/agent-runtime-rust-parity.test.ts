import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import activeToolFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/active-tool-resolution.json";
import normalizerFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/pi-event-normalizer.json";
import shellCommandFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/shell-command.json";
import toolFilterFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/tool-filter.json";
import toolRegistryFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/tool-registry.json";
import turnModelFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-model.json";
import { resolveActiveToolNames } from "./active-tool-resolution";
import { normalizePiEvent } from "./pi-event-normalizer";
import { classifyShellCommand, ToolRegistry } from "./tools/registry";
import {
  disallowedToolReason,
  filteredTurnToolNames,
  growOnlyToolNames,
  type TurnToolDecision,
} from "./turn-tool-exposure";
import {
  resolveAgentTurnModel,
  resolveExplicitTurnModel,
  resolveTurnModel,
  type TurnModelDeps,
  userTurnPromptInput,
} from "./user-turn-model";

// Shared with crates/modus-agent-runtime/tests/parity.rs so the Rust port and
// the TypeScript runtime helpers are held to the same expectations.

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Row = Record<string, any>;

afterEach(() => {
  vi.restoreAllMocks();
});

function outcome(fn: () => unknown): Row {
  try {
    const value = fn();
    return { result: value === undefined ? "undefined" : value };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function deps(row: Row): TurnModelDeps {
  return {
    defaultModelId: () => row.deps.defaultModelId,
    isUsable: (id) => (row.deps.usable as string[]).includes(id),
  };
}

const expectedOutcome = (row: Row): Row =>
  "error" in row ? { error: row.error } : { result: row.result };

describe("agent runtime Rust parity fixtures", () => {
  it("normalizes pi events exactly like the fixtures", () => {
    for (const testCase of normalizerFixture.cases as Row[]) {
      vi.spyOn(Date, "now").mockReturnValue(testCase.nowMs);
      const state = { nextFallbackId: 0, activeMessageIds: {}, idPrefix: testCase.idPrefix };
      for (const [index, step] of (testCase.steps as Row[]).entries()) {
        const run = () =>
          normalizePiEvent(testCase.sessionId, step.event as AgentSessionEvent, state, step.runId);
        const label = `${testCase.name} step ${index}`;
        if (step.throws) {
          expect(run, label).toThrow(TypeError);
        } else {
          expect(JSON.stringify(run()), label).toBe(JSON.stringify(step.expected));
        }
      }
    }
  });

  it("resolves turn models exactly like the fixtures", () => {
    for (const row of turnModelFixture.resolveTurnModel as Row[]) {
      expect(outcome(() => resolveTurnModel(row.candidate, deps(row)))).toEqual(
        expectedOutcome(row),
      );
    }
    for (const row of turnModelFixture.resolveExplicitTurnModel as Row[]) {
      expect(outcome(() => resolveExplicitTurnModel(row.candidate, deps(row)))).toEqual(
        expectedOutcome(row),
      );
    }
    for (const row of turnModelFixture.resolveAgentTurnModel as Row[]) {
      expect(
        outcome(() =>
          resolveAgentTurnModel(
            row.agentModelId,
            row.sessionModelId,
            row.isAgentSession,
            deps(row),
          ),
        ),
      ).toEqual(expectedOutcome(row));
    }
    for (const row of turnModelFixture.userTurnPromptInput as Row[]) {
      expect(
        JSON.stringify(
          userTurnPromptInput(row.parsed, "turnModelId" in row ? row.turnModelId : undefined),
        ),
      ).toBe(JSON.stringify(row.expected));
    }
  });

  it("resolves active session tools exactly like the fixtures", () => {
    const registry = new ToolRegistry(activeToolFixture.entries as never);
    for (const row of activeToolFixture.resolveActiveToolNames as Row[]) {
      expect(resolveActiveToolNames(row.profile, row.facts, registry), row.name).toEqual(
        row.expected,
      );
    }
  });

  it("resolves tool registry decisions exactly like the fixtures", () => {
    const registry = new ToolRegistry(toolRegistryFixture.entries as never);
    for (const row of toolRegistryFixture.resolveActiveTools as Row[]) {
      expect(
        registry.resolveActiveTools(row.profile, { enable: row.enable, disable: row.disable }),
        row.name,
      ).toEqual(row.expected);
    }
    for (const row of toolRegistryFixture.capabilitiesFor as Row[]) {
      expect(registry.capabilitiesFor(row.tool), row.name).toEqual(row.expected);
    }
    for (const row of toolRegistryFixture.isReadOnlySafe as Row[]) {
      expect(registry.isReadOnlySafe(row.tool), row.name).toBe(row.expected);
    }
    for (const row of toolRegistryFixture.matchesSelector as Row[]) {
      expect(registry.matchesSelector(row.tool, row.selector), row.name).toBe(row.expected);
    }
  });

  it("classifies shell command risk exactly like the fixtures", () => {
    for (const row of shellCommandFixture.classifyShellCommand as Row[]) {
      expect(classifyShellCommand(row.command), row.name).toEqual(row.expected);
    }
  });

  it("applies turn tool exposure decisions exactly like the fixtures", () => {
    for (const row of toolFilterFixture.growOnlyToolNames as Row[]) {
      expect(growOnlyToolNames(row.previous, row.allowed), row.name).toEqual(row.expected);
    }
    for (const row of toolFilterFixture.filteredTurnToolNames as Row[]) {
      const decision = (
        row.mode === "on" ? { mode: "on", selected: row.selected } : { mode: row.mode }
      ) as TurnToolDecision;
      expect(filteredTurnToolNames(row.allowed, decision), row.name).toEqual(row.expected);
    }
    for (const row of toolFilterFixture.disallowedToolReason as Row[]) {
      expect(
        disallowedToolReason(row.toolName, {
          profile: row.profile,
          allowed: new Set(row.allowed),
          allowedOutsidePlan: new Set(row.allowedOutsidePlan),
        }),
        row.name,
      ).toBe(row.expected);
    }
  });
});
