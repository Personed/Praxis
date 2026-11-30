import { GOAL_TOOL_NAMES, TOOLS_EXPAND_TOOL_NAME, type ToolProfileName } from "../../shared/tools";
import type { ToolSelection } from "../local-models/tool-ranker";
import { CORE_TOOL_NAMES } from "../local-models/turn-tool-filter";

/**
 * Tools exposed to the model for this turn: the session's earlier set, in its
 * original order, plus any newly allowed tool appended at the end. The array
 * never shrinks or reorders, so the provider's prompt cache over tools, system
 * prompt and history stays valid across turns and mode switches. Tools that are
 * exposed but not allowed this turn are refused at call time.
 */
export function growOnlyToolNames(
  previous: readonly string[] | undefined,
  allowed: readonly string[],
): string[] {
  if (!previous) return [...allowed];
  const seen = new Set(previous);
  return [...previous, ...allowed.filter((name) => !seen.has(name))];
}

/**
 * RERANK-03 local tool filter decision for one turn. "off": the filter is off
 * (today's behaviour, every allowed tool). "fallback": on, but the selection
 * failed or was late, so every allowed tool. "on": core tools + tools_expand +
 * `selected` (the ranked top-k, only on the session's first turn).
 */
export type TurnToolDecision =
  | { mode: "off" }
  | { mode: "fallback"; selection?: ToolSelection }
  | { mode: "on"; selected: readonly string[]; selection?: ToolSelection };

/** Tools a turn proposes to expose (before growOnlyToolNames). */
export function filteredTurnToolNames(
  allowed: readonly string[],
  decision: TurnToolDecision,
): string[] {
  if (decision.mode !== "on") return [...allowed];
  // Active goal tools are always sent (never ranked), like core tools.
  const keep = new Set<string>([
    ...CORE_TOOL_NAMES,
    TOOLS_EXPAND_TOOL_NAME,
    ...GOAL_TOOL_NAMES,
    ...decision.selected,
  ]);
  return allowed.filter((name) => keep.has(name));
}

/** What the current turn may call; see disallowedToolReason. */
export type TurnToolLimits = {
  profile: ToolProfileName;
  allowed: ReadonlySet<string>;
  /** Tools this session could call in a non-Plan turn (group/subagent limits still applied). */
  allowedOutsidePlan: ReadonlySet<string>;
};

/**
 * Refusal text for a tool that is exposed (grow-only set) but not allowed this
 * turn. The Plan Mode explanation is used only when Plan Mode is the actual
 * cause; group, subagent and any other limits keep the generic message.
 */
export function disallowedToolReason(toolName: string, limits: TurnToolLimits): string {
  if (limits.profile === "plan" && limits.allowedOutsidePlan.has(toolName)) {
    return `Blocked ${toolName}: Plan Mode is read-only. Use ${[...limits.allowed].join(", ")} to research and write the plan, or ask the user to switch to Build mode.`;
  }
  return `${toolName} is not available in this turn. Use the tools this turn allows.`;
}
