import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { estimateTurnTokenBudget } from "./turn-token-budget";

/**
 * Measures the aggregate model-request budget at Pi's real context boundary.
 * The hook is observational only: it never changes messages or blocks a turn,
 * and its log carries model/count fields only — no prompt or tool content.
 */
export function createModusContextBudgetExtension(
  log: (message: string) => void = console.info,
): ExtensionFactory {
  return (pi) => {
    let lastSignature = "";
    pi.on("context", (event, ctx) => {
      try {
        const active = new Set(pi.getActiveTools());
        const estimate = estimateTurnTokenBudget({
          systemPrompt: ctx.getSystemPrompt(),
          tools: pi.getAllTools().filter((tool) => active.has(tool.name)),
          messages: event.messages,
          modelId: ctx.model?.id,
          contextWindow: ctx.model?.contextWindow,
        });
        const signature = [
          ctx.model?.id ?? "none",
          estimate.totalTokens,
          estimate.systemTokens,
          estimate.rulesTokens,
          estimate.toolTokens,
          estimate.memoryTokens,
          estimate.historyTokens,
          estimate.effectiveInputBudgetTokens,
        ].join(":");
        if (signature === lastSignature) return undefined;
        lastSignature = signature;
        log(
          `[modus] turn context budget: model=${ctx.model?.id ?? "unknown"} total=${estimate.totalTokens} budget=${estimate.effectiveInputBudgetTokens} system=${estimate.systemTokens} tools=${estimate.toolTokens} rules=${estimate.rulesTokens} memory=${estimate.memoryTokens} history=${estimate.historyTokens} threshold=${estimate.compactionThresholdTokens} headroom=${estimate.remainingHeadroomTokens} over=${estimate.overCompactionThreshold}`,
        );
      } catch {
        // Budget telemetry must never affect the model request.
      }
      return undefined;
    });
  };
}
