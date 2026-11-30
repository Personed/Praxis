/** Pure cancellation-state decisions shared with the Rust runtime foundation. */

/** Mirrors JavaScript `||` short-circuiting: a live cancellation never reads persisted state. */
export function isRunCancellationRequested(
  cancelling: boolean,
  persistedStatus: () => string | undefined,
): boolean {
  return cancelling || persistedStatus() === "cancelled";
}

export type RunFailureResolution = "missing" | "cancelled" | "failed";

/** How the turn failure path resolves after re-reading the durable run row. */
export function resolveRunFailure(input: {
  runExists: boolean;
  persistedStatus?: string | undefined;
  cancelling: boolean;
}): RunFailureResolution {
  if (!input.runExists) return "missing";
  if (input.persistedStatus === "cancelled" || input.cancelling) return "cancelled";
  return "failed";
}

/** Mirrors the lazy persisted-row read used after aborting a session tree. */
export function shouldCleanupRunProcessesAfterAbort(input: {
  hasActiveRun: boolean;
  runtimeWasLoaded: boolean;
  persistedStatus: () => string | undefined;
}): boolean {
  return input.hasActiveRun && (input.runtimeWasLoaded || input.persistedStatus() === "cancelled");
}

/** The finalizer may idle the session unless a terminal error/cancel state won. */
export function shouldMarkSessionIdleAfterTurn(persistedStatus: string | undefined): boolean {
  return persistedStatus !== "error" && persistedStatus !== "cancelled";
}
