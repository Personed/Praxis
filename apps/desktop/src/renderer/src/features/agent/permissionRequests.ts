import type { AgentEvent, PermissionRequest } from "../../../../shared/contracts";

export function latestPendingPermissionRequest(
  events: Array<{ event: AgentEvent }>,
): PermissionRequest | undefined {
  const pending = new Map<string, PermissionRequest>();
  const resolved = new Set<string>();

  // Resolution is terminal for a request id, independent of event ordering.
  // Hydration/merge paths can transiently place a persisted resolution before
  // its older request; treating that as a re-opened request resurrects an
  // already-approved approval card after remount or restart.
  for (const { event } of events) {
    if (event.type === "permission.resolved") resolved.add(event.requestId);
  }

  for (const { event } of events) {
    if (event.type === "permission.requested" && !resolved.has(event.request.id)) {
      pending.delete(event.request.id);
      pending.set(event.request.id, event.request);
    }
  }

  return Array.from(pending.values()).at(-1);
}
