import { describe, expect, it, vi } from "vitest";
import { createModusContextBudgetExtension } from "./pi-context-budget-extension";
import { estimateTurnTokenBudget, remainingMemoryTokenBudget } from "./turn-token-budget";

const user = (text: string) =>
  ({ role: "user", content: [{ type: "text", text }] }) as Parameters<
    typeof estimateTurnTokenBudget
  >[0]["messages"][number];

describe("turn token budget", () => {
  it("aggregates system, tools, rules, memory and history in one chars/4 estimate", () => {
    const memoryBlock = "<project_memory_context>memory fact</project_memory_context>";
    const result = estimateTurnTokenBudget({
      systemPrompt: `system instructions\n\n<project_rules>workspace rules</project_rules>`,
      tools: [
        {
          name: "read",
          description: "Read a file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
      messages: [user("first turn"), user(`${memoryBlock}\n\nsecond turn`)],
      modelId: "unknown-model",
      contextWindow: 200_000,
    });
    expect(result.systemTokens).toBeGreaterThan(0);
    expect(result.rulesTokens).toBeGreaterThan(0);
    expect(result.toolTokens).toBeGreaterThan(0);
    expect(result.memoryTokens).toBeGreaterThan(0);
    expect(result.historyTokens).toBeGreaterThan(0);
    expect(result.totalTokens).toBe(
      result.systemTokens +
        result.rulesTokens +
        result.toolTokens +
        result.memoryTokens +
        result.historyTokens,
    );
    expect(result.contextWindow).toBe(200_000);
    expect(result.effectiveInputBudgetTokens).toBe(192_000);
    expect(result.compactionThresholdTokens).toBeGreaterThan(0);
  });

  it("does not double count rules inside the assembled system prompt", () => {
    const result = estimateTurnTokenBudget({
      systemPrompt: "<project_rules>rules only</project_rules>",
      tools: [],
      messages: [],
      contextWindow: 200_000,
    });
    expect(result.systemTokens).toBe(0);
    expect(result.rulesTokens).toBeGreaterThan(0);
  });

  it("extracts effective global and workspace rules from the assembled system prompt", () => {
    const result = estimateTurnTokenBudget({
      systemPrompt:
        'base\n\n<global_guidance>global rules</global_guidance>\n\n<project_rules>workspace rules</project_rules>\n\n<project_instructions path="AGENTS.md">agents rules</project_instructions>',
      tools: [],
      messages: [],
      contextWindow: 200_000,
    });
    expect(result.rulesTokens).toBeGreaterThan(10);
    expect(result.systemTokens).toBeGreaterThan(0);
  });

  it("subtracts project memory blocks from history so memory is counted once", () => {
    const memoryBlock = `<project_memory_context>${"m".repeat(400)}</project_memory_context>`;
    const withMemory = estimateTurnTokenBudget({
      systemPrompt: "",
      tools: [],
      messages: [user(memoryBlock)],
      contextWindow: 200_000,
    });
    expect(withMemory.memoryTokens).toBeGreaterThan(100);
    expect(withMemory.historyTokens).toBe(0);
  });

  it("measures model-specific limits from the declared context window", () => {
    const large = estimateTurnTokenBudget({
      systemPrompt: "",
      tools: [],
      messages: [],
      modelId: "custom-large",
      contextWindow: 1_000_000,
    });
    expect(large.contextWindow).toBe(1_000_000);
    expect(large.effectiveInputBudgetTokens).toBe(992_000);
  });
});

it("allocates memory only from the compaction-safe aggregate headroom", () => {
  const base = {
    systemTokens: 100,
    rulesTokens: 100,
    toolTokens: 100,
    memoryTokens: 0,
    historyTokens: 100,
    contextWindow: 200_000,
    outputReserveTokens: 8_000,
    effectiveInputBudgetTokens: 192_000,
    compactionThresholdTokens: 153_600,
    remainingHeadroomTokens: 192_000,
    overCompactionThreshold: false,
  };
  expect(remainingMemoryTokenBudget({ ...base, totalTokens: 1000 }, 1200)).toBe(1200);
  expect(remainingMemoryTokenBudget({ ...base, totalTokens: 153_100 }, 1200)).toBe(499);
  expect(remainingMemoryTokenBudget({ ...base, totalTokens: 154_000 }, 1200)).toBe(0);
});

describe("context budget extension", () => {
  it("measures at the real context boundary and logs counts without prompt content", () => {
    let handler: ((event: unknown, ctx: unknown) => undefined) | undefined;
    const log = vi.fn();
    const pi = {
      on: (eventName: string, next: typeof handler) => {
        if (eventName === "context") handler = next;
      },
      getActiveTools: () => ["read"],
      getAllTools: () => [
        {
          name: "read",
          description: "Read a file",
          parameters: { type: "object" },
          promptGuidelines: [],
        },
      ],
    };
    createModusContextBudgetExtension(log)(pi as never);
    const ctx = {
      model: { id: "fixture-model", contextWindow: 200_000 },
      getSystemPrompt: () => "secret-system-text <project_rules>secret-rule-text</project_rules>",
    };
    handler?.({ messages: [user("secret-user-text")] }, ctx);
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0]?.[0] as string;
    expect(line).toContain("model=fixture-model");
    expect(line).toContain("system=");
    expect(line).toContain("tools=");
    expect(line).toContain("rules=");
    expect(line).toContain("memory=");
    expect(line).toContain("history=");
    expect(line).not.toContain("secret-system-text");
    expect(line).not.toContain("secret-user-text");
    expect(line).not.toContain("secret-rule-text");

    handler?.({ messages: [user("secret-user-text")] }, ctx);
    expect(log).toHaveBeenCalledTimes(1);
    handler?.({ messages: [user("secret-user-text much longer")] }, ctx);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
