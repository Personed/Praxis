/** Host-independent gates for closing durable runs left open by a dead process. */
export type OrphanReconciliationFacts = {
  planBuildReserved: boolean;
  preflightReserved: boolean;
  isStreaming?: boolean | undefined;
  isCompacting?: boolean | undefined;
};

export function mayReconcileOrphanedRuns(facts: OrphanReconciliationFacts): boolean {
  return (
    !facts.planBuildReserved &&
    !facts.preflightReserved &&
    !facts.isStreaming &&
    !facts.isCompacting
  );
}

export type OrphanIdleSettlementFacts = {
  hasOutputTracker: boolean;
  isStreaming?: boolean | undefined;
  isCompacting?: boolean | undefined;
  persistedStatus?: string | undefined;
  openRunCount: number;
};

export function shouldSettleSessionIdleAfterOrphanClosure(
  facts: OrphanIdleSettlementFacts,
): boolean {
  return (
    !facts.hasOutputTracker &&
    !facts.isStreaming &&
    !facts.isCompacting &&
    facts.persistedStatus === "running" &&
    facts.openRunCount === 0
  );
}
