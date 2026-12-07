import { compact, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  calculateCompactionMetrics,
  getCompactionPolicy,
} from "./harness/compaction/compaction-policy";
import {
  appendPreservationToSummary,
  type CompactionPreservationInput,
} from "./harness/compaction/compaction-preservation";
import {
  pruneDuplicateToolResults,
  SAFE_DUPLICATE_PRUNE_TOOL_NAMES,
} from "./harness/compaction/compaction-pruner";
import { isFeatureFlagEnabled } from "./harness/feature-flags";
import { HarnessObserver } from "./harness/observability/harness-observer";

export type CompactionPruningScope = {
  sessionId: string;
  runId: string;
  observerSessionToken: symbol;
  /** Runtime-validated builtin, informational, read-only tools. */
  toolNames?: readonly string[];
  /**
   * X1/HAR-01: snapshot of durable session state (objective, criteria,
   * decisions, active errors, evidence, recoverable spill ids) captured at
   * compaction time. Supplied by the runtime, which owns the live stores.
   */
  preservation?: () => CompactionPreservationInput | undefined;
};

/**
 * Installs two fail-open hooks:
 * - a context hook pruning exact duplicate read-only tool results;
 * - a `session_before_compact` hook that runs Pi's own native compaction
 * summarization and appends the structured Modus preservation block
 * (objective, criteria, decisions, active errors, evidence, spill ids) to
 * the summary, so real compactions stop losing authoritative task state.
 * Both hooks degrade to Pi's unchanged default behavior on any failure: the
 * preservation hook returns `undefined` unless it can produce the native
 * summary itself, so summarization quality is never at risk.
 */
export function createModusCompactionExtension(
  getCurrentScope: () => CompactionPruningScope | undefined,
): ExtensionFactory {
  return (pi) => {
    pi.on("context", (event, ctx) => {
      try {
        if (!isFeatureFlagEnabled("MODUS_COMPACTION_PRUNING") || ctx.signal?.aborted) {
          return undefined;
        }

        const scope = getCurrentScope();
        if (
          !scope?.sessionId ||
          !scope.runId ||
          !HarnessObserver.getInstance().isSessionCurrent(
            scope.sessionId,
            scope.observerSessionToken,
          )
        ) {
          return undefined;
        }

        const usage = ctx.getContextUsage();
        if (!usage || typeof usage.tokens !== "number" || !Number.isFinite(usage.tokens)) {
          return undefined;
        }

        const model = ctx.model;
        const policy = getCompactionPolicy(model?.id, model?.contextWindow);
        const metrics = calculateCompactionMetrics(policy, Math.max(0, usage.tokens));
        if (!metrics.isOverThreshold || metrics.tokensToPrune <= 0) return undefined;

        const toolNames = new Set(scope.toolNames ?? SAFE_DUPLICATE_PRUNE_TOOL_NAMES);
        const pruned = pruneDuplicateToolResults(event.messages, toolNames);
        if (pruned.prunedCount === 0 || pruned.measuredContextBytesRemoved <= 0) {
          return undefined;
        }

        return { messages: pruned.messages };
      } catch {
        // A pruning failure must never block or alter the model request.
        return undefined;
      }
    });

    pi.on("session_before_compact", async (event, ctx) => {
      try {
        if (!isFeatureFlagEnabled("MODUS_COMPACTION_PRUNING") || event.signal?.aborted) {
          return undefined;
        }

        const scope = getCurrentScope();
        if (
          !scope?.sessionId ||
          !scope.runId ||
          !HarnessObserver.getInstance().isSessionCurrent(
            scope.sessionId,
            scope.observerSessionToken,
          )
        ) {
          return undefined;
        }

        const preservation = scope.preservation?.();
        if (!preservation) {
          return undefined;
        }

        const model = ctx.model;
        if (!model) {
          return undefined;
        }
        const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
        if (!auth.ok) {
          return undefined;
        }

        // Run Pi's own native summarization with the same preparation, then
        // append the structured preservation block. The narrative summary is
        // byte-identical to what Pi would have produced; the block only adds.
        const native = await compact(
          event.preparation,
          model,
          auth.apiKey,
          auth.headers,
          event.customInstructions,
          event.signal,
        );
        if (event.signal?.aborted) {
          return undefined;
        }

        return {
          compaction: {
            summary: appendPreservationToSummary(native.summary, preservation),
            firstKeptEntryId: native.firstKeptEntryId,
            tokensBefore: native.tokensBefore,
            details: {
              ...(native.details && typeof native.details === "object" ? native.details : {}),
              modusPreservation: true,
            },
          },
        };
      } catch {
        // Any failure (model resolution, summarization, extraction) falls back
        // to Pi's default compaction path, unchanged.
        return undefined;
      }
    });
  };
}
