/**
 * Shared local token estimate. Pi's compaction estimator uses chars/4 for
 * messages; text-only envelopes use the same unit so component budgets can be
 * aggregated without mixing bytes and tokens.
 */
export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
