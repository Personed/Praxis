import type { TerminalInfo } from "../../shared/contracts";

export type TerminalSummaryRecord = {
  info: TerminalInfo;
  /** Rendered VT text. Kept lazy so filtering/sorting does not read volatile screens. */
  render(): string;
};

/**
 * Compact, model-facing terminal snapshot shared with the Rust terminal core.
 * Pure over insertion-ordered records; process state and the VT grid stay with
 * the terminal service.
 */
export function summarizeTerminalRecords(
  records: readonly TerminalSummaryRecord[],
  filter?: { sessionId?: string; workspaceId?: string },
): string {
  const matching = records.filter((record) => {
    if (filter?.sessionId && record.info.sessionId !== filter.sessionId) {
      return record.info.origin === "user" && record.info.workspaceId === filter.workspaceId;
    }
    if (filter?.workspaceId && record.info.workspaceId !== filter.workspaceId) {
      return false;
    }
    return true;
  });
  if (matching.length === 0) {
    return "";
  }

  const lines = matching
    .sort((a, b) => a.info.startedAt.localeCompare(b.info.startedAt))
    .slice(-12)
    .map((record) => {
      const state =
        record.info.status === "running" ? "running" : `exited ${record.info.exitCode ?? "?"}`;
      const pid = record.info.pid !== undefined ? `, pid ${record.info.pid}` : "";
      const label = record.info.command ?? `${record.info.shell} (interactive)`;
      const lastLine =
        record
          .render()
          .split("\n")
          .map((value) => value.trim())
          .filter(Boolean)
          .pop() ?? "";
      const tail = lastLine ? ` → ${lastLine.slice(0, 80)}` : "";
      return `- ${record.info.id} [${state}${pid}] ${label}${tail}`;
    });

  return lines.join("\n");
}
