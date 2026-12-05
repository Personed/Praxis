import { estimateTokens as estimatePiMessageTokens } from "@earendil-works/pi-coding-agent";
import { estimateTextTokens } from "../../shared/token-estimator";
import {
  calculateCompactionMetrics,
  getCompactionPolicy,
} from "./harness/compaction/compaction-policy";

type PiMessage = Parameters<typeof estimatePiMessageTokens>[0];

export type TurnTokenBudgetTool = {
  name: string;
  description: string;
  parameters: unknown;
};

export type TurnTokenBudgetInput = {
  systemPrompt: string;
  tools: readonly TurnTokenBudgetTool[];
  messages: readonly PiMessage[];
  modelId?: string | undefined;
  contextWindow?: number | undefined;
};

export type TurnTokenBudgetEstimate = {
  systemTokens: number;
  rulesTokens: number;
  toolTokens: number;
  memoryTokens: number;
  historyTokens: number;
  totalTokens: number;
  contextWindow: number;
  outputReserveTokens: number;
  effectiveInputBudgetTokens: number;
  compactionThresholdTokens: number;
  remainingHeadroomTokens: number;
  overCompactionThreshold: boolean;
};

function serializedToolTokens(tool: TurnTokenBudgetTool): number {
  return estimateTextTokens(
    [tool.name, tool.description, JSON.stringify(tool.parameters) ?? ""].join("\n"),
  );
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") out.push(record.text);
  if (typeof record.thinking === "string") out.push(record.thinking);
  if (typeof record.command === "string") out.push(record.command);
  if (typeof record.output === "string") out.push(record.output);
  collectStrings(record.content, out);
}

export function rulesBlocksFromSystemPrompt(systemPrompt: string): string[] {
  const blocks: string[] = [];
  const pattern =
    /<(global_guidance|project_rules|project_instructions)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
  for (const match of systemPrompt.matchAll(pattern)) blocks.push(match[0]);
  return blocks;
}

export function projectMemoryBlocksFromMessages(messages: readonly PiMessage[]): string[] {
  const textParts: string[] = [];
  for (const message of messages) {
    if ((message as { role?: unknown }).role === "user") collectStrings(message, textParts);
  }
  const blocks: string[] = [];
  const pattern = /<project_memory_context>[\s\S]*?<\/project_memory_context>/gi;
  for (const text of textParts) {
    for (const match of text.matchAll(pattern)) blocks.push(match[0]);
  }
  return blocks;
}

/**
 * Memory receives only the headroom left after the fixed turn envelope inside
 * the model-specific compaction-safe input budget, capped by the caller's own
 * memory budget. A zero result is meaningful: automatic memory must not push an
 * already saturated turn across the measured budget.
 */
export function remainingMemoryTokenBudget(
  estimate: TurnTokenBudgetEstimate,
  requestedMemoryBudgetTokens: number,
): number {
  return Math.min(
    Math.max(0, Math.floor(requestedMemoryBudgetTokens)),
    Math.max(0, estimate.compactionThresholdTokens - estimate.totalTokens - 1),
  );
}

/**
 * Non-persisted per-request estimate. The categories are intentionally
 * non-overlapping: rules are subtracted from the assembled system prompt and
 * project-memory blocks are subtracted from message history. This remains an
 * estimate, but every category uses the same chars/4 unit as Pi compaction.
 */
export function estimateTurnTokenBudget(input: TurnTokenBudgetInput): TurnTokenBudgetEstimate {
  const extractedRulesBlocks = rulesBlocksFromSystemPrompt(input.systemPrompt);
  const rulesTokens = extractedRulesBlocks.reduce(
    (sum, block) => sum + estimateTextTokens(block),
    0,
  );
  const systemTokens = Math.max(0, estimateTextTokens(input.systemPrompt) - rulesTokens);
  const toolTokens = input.tools.reduce((sum, tool) => sum + serializedToolTokens(tool), 0);
  const messageTokens = input.messages.reduce(
    (sum, message) => sum + estimatePiMessageTokens(message),
    0,
  );
  const memoryTokens = projectMemoryBlocksFromMessages(input.messages).reduce(
    (sum, block) => sum + estimateTextTokens(block),
    0,
  );
  const historyTokens = Math.max(0, messageTokens - memoryTokens);
  const totalTokens = systemTokens + rulesTokens + toolTokens + memoryTokens + historyTokens;
  const policy = getCompactionPolicy(input.modelId, input.contextWindow);
  const metrics = calculateCompactionMetrics(policy, totalTokens);
  return {
    systemTokens,
    rulesTokens,
    toolTokens,
    memoryTokens,
    historyTokens,
    totalTokens,
    contextWindow: policy.contextWindow,
    outputReserveTokens: policy.outputReserve,
    effectiveInputBudgetTokens: metrics.effectiveCapacity,
    compactionThresholdTokens: metrics.triggerThresholdTokens,
    remainingHeadroomTokens: metrics.remainingHeadroom,
    overCompactionThreshold: metrics.isOverThreshold,
  };
}
