/** Pure lifecycle ownership helpers shared with the Rust runtime foundation. */

/** Removes a run output tracker only when the caller still owns the current entry. */
export function removeRunOutputTrackerIfOwned<T>(
  trackers: Map<string, T>,
  sessionId: string,
  owner: T,
): boolean {
  if (trackers.get(sessionId) !== owner) return false;
  return trackers.delete(sessionId);
}
