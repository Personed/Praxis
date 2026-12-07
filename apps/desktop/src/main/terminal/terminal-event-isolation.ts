import type { TerminalEvent } from "../../shared/contracts";

/**
 * SEC-05/S4 event-stream isolation: terminal output must only reach windows
 * whose main-owned workspace selection matches the terminal's workspace. All
 * decision logic lives here, dependency-free, so the delivery boundary in
 * `terminal-service.ts` stays a thin wiring layer over provable rules.
 */

/** Workspace that owns the terminal an event refers to. */
export function terminalEventWorkspaceId(
  event: TerminalEvent,
  workspaceIdByTerminalId: (terminalId: string) => string | undefined,
): string | undefined {
  if (event.type === "terminal.created") {
    return event.terminal.workspaceId;
  }
  return workspaceIdByTerminalId(event.terminalId);
}

/**
 * Decide whether a window may receive events for `eventWorkspaceId`, given the
 * main-owned selection bound to that window. Fails closed: no selection, or a
 * mismatch, means no delivery. Events whose owning workspace cannot be
 * resolved are never deliverable.
 */
export function workspaceMayReceiveTerminalEvent(
  eventWorkspaceId: string | undefined,
  windowWorkspaceId: string | undefined,
): boolean {
  if (!eventWorkspaceId || !windowWorkspaceId) {
    return false;
  }
  return eventWorkspaceId === windowWorkspaceId;
}
