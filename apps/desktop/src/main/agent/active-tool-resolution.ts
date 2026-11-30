import {
  GOAL_TOOL_NAMES,
  SUBAGENT_TOOL_NAMES,
  TOOLS_EXPAND_TOOL_NAME,
  type ToolProfileName,
  WAIT_TOOL_NAME,
} from "../../shared/tools";
import type { ToolRegistry } from "./tools/registry";

/** Sentinel in a librarian's tool list meaning "include the host's read-only MCP allowlist". */
export const MCP_READ_ONLY_ALLOWLIST_SELECTOR = "mcp:read-only-allowlist";

/** Host-independent facts needed to resolve the active tool names for one session. */
export type ActiveToolResolutionFacts = {
  parentSession: boolean;
  subagentRole?: string;
  subagentTools?: readonly string[];
  subagentDisallowedTools?: readonly string[];
  allowlistedMcpNames: readonly string[];
  turnToolFilterEnabled: boolean;
  goalToolsActive: boolean;
  subagentReadOnly?: boolean;
};

/**
 * Pure active-tool resolution. The host still owns profile catalogs, subagent
 * Markdown discovery, MCP allowlist state, feature flags and goal state; this
 * function owns only the deterministic combination of those facts.
 */
export function resolveActiveToolNames(
  profile: ToolProfileName,
  facts: ActiveToolResolutionFacts,
  registry: ToolRegistry,
): string[] {
  let active = registry.resolveActiveTools(profile);
  const includeAllowlistedMcp =
    facts.subagentRole === "librarian" &&
    facts.subagentTools?.includes(MCP_READ_ONLY_ALLOWLIST_SELECTOR) === true;
  if (facts.parentSession) {
    const selectors = (facts.subagentTools ?? []).filter(
      (selector) => selector !== MCP_READ_ONLY_ALLOWLIST_SELECTOR,
    );
    active = active.filter((name) => {
      if (facts.allowlistedMcpNames.includes(name)) return includeAllowlistedMcp;
      return (
        !facts.subagentTools?.length ||
        selectors.some((selector) => registry.matchesSelector(name, selector))
      );
    });
  }
  const disabled = new Set<string>();
  // RERANK-03: the meta-tool exists only while the local tool filter is on, and
  // only for top-level sessions (subagents are not filtered).
  if (facts.parentSession || !facts.turnToolFilterEnabled) disabled.add(TOOLS_EXPAND_TOOL_NAME);
  // define-goal: goal tools only once the skill is active in a top-level session
  // (invoked, its built-in SKILL.md read, or a saved goal). See goal-state.ts.
  if (facts.parentSession || !facts.goalToolsActive) {
    for (const name of GOAL_TOOL_NAMES) disabled.add(name);
  }
  if (facts.parentSession) {
    // Parent-only orchestration: children neither spawn peers nor wait on them.
    for (const name of SUBAGENT_TOOL_NAMES) disabled.add(name);
    disabled.add(WAIT_TOOL_NAME);
  }
  if (facts.subagentReadOnly) {
    for (const name of active) {
      if (!registry.isReadOnlySafe(name)) {
        disabled.add(name);
      }
    }
  }
  for (const selector of facts.subagentDisallowedTools ?? []) {
    for (const name of active) {
      if (registry.matchesSelector(name, selector)) {
        disabled.add(name);
      }
    }
  }
  return active.filter((name) => !disabled.has(name));
}
