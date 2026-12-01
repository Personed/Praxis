import type { TerminalInfo } from "../../shared/contracts";

export type TerminalActionRecord = {
  info: TerminalInfo;
  exited: boolean;
};

/** Whether terminal input should be forwarded to the PTY host. */
export function acceptsTerminalInput(record: TerminalActionRecord | undefined): boolean {
  return record !== undefined && !record.exited;
}

/** Update the stored terminal size when live; caller applies grid/host side effects. */
export function resizeTerminalRecord(
  record: TerminalActionRecord | undefined,
  cols: number,
  rows: number,
): boolean {
  if (!record || record.exited) {
    return false;
  }
  record.info.cols = cols;
  record.info.rows = rows;
  return true;
}

/** Whether a host kill should be sent while keeping the record as history. */
export function shouldKillTerminal(record: TerminalActionRecord | undefined): boolean {
  return acceptsTerminalInput(record);
}

export type TerminalRemoval<T extends TerminalActionRecord> = {
  record: T;
  wasRunning: boolean;
};

/** Forget a terminal and report whether the caller must kill a live host process. */
export function removeTerminalRecord<T extends TerminalActionRecord>(
  records: Map<string, T>,
  terminalId: string,
): TerminalRemoval<T> | undefined {
  const record = records.get(terminalId);
  if (!record) {
    return undefined;
  }
  records.delete(terminalId);
  return { record, wasRunning: !record.exited };
}

/** Terminal summaries in insertion order. */
export function terminalInfos<T extends TerminalActionRecord>(
  records: Iterable<T>,
): TerminalInfo[] {
  return [...records].map((record) => ({ ...record.info }));
}
