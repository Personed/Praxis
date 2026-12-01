import type { TerminalEvent, TerminalInfo } from "../../shared/contracts";
import {
  appendTerminalOutput,
  type TerminalOutputState,
  terminalIdsToPrune,
} from "./terminal-registry-state";

export type HostEvent =
  | { type: "spawned"; id: string; pid?: number }
  | { type: "data"; id: string; data: string }
  | { type: "exit"; id: string; exit_code?: number }
  | { type: "error"; id?: string; message: string };

export type TerminalHostEventRecord = {
  info: TerminalInfo;
  output: TerminalOutputState;
  exited: boolean;
};

export type TerminalHostEventEffects<T extends TerminalHostEventRecord = TerminalHostEventRecord> =
  {
    events: TerminalEvent[];
    dataChanged: string[];
    exited: string[];
    exitedRecords: T[];
    pruned: string[];
    prunedRecords: T[];
    managedProcessChanged: boolean;
  };

function emptyEffects<T extends TerminalHostEventRecord>(): TerminalHostEventEffects<T> {
  return {
    events: [],
    dataChanged: [],
    exited: [],
    exitedRecords: [],
    pruned: [],
    prunedRecords: [],
    managedProcessChanged: false,
  };
}

function appendOutput<T extends TerminalHostEventRecord>(
  records: Map<string, T>,
  terminalId: string,
  data: string,
  effects: TerminalHostEventEffects<T>,
): void {
  const record = records.get(terminalId);
  if (!record) {
    return;
  }
  record.output = appendTerminalOutput(record.output, data);
  effects.dataChanged.push(terminalId);
}

function markExited<T extends TerminalHostEventRecord>(
  records: Map<string, T>,
  terminalId: string,
  exitCode: number,
  endedAt: string,
  effects: TerminalHostEventEffects<T>,
): void {
  const record = records.get(terminalId);
  if (!record || record.exited) {
    return;
  }
  record.exited = true;
  record.info.status = "exited";
  record.info.exitCode = exitCode;
  record.info.endedAt = endedAt;
  effects.exited.push(terminalId);
  effects.exitedRecords.push(record);
  for (const prunedId of terminalIdsToPrune(records.values())) {
    const pruned = records.get(prunedId);
    if (pruned) {
      effects.pruned.push(prunedId);
      effects.prunedRecords.push(pruned);
      records.delete(prunedId);
    }
  }
  effects.managedProcessChanged = true;
}

/** Pure state/effect port of `handleHostEvent`; IO side effects stay with the caller. */
export function applyTerminalHostEvent<T extends TerminalHostEventRecord>(
  records: Map<string, T>,
  event: HostEvent,
  endedAt: string,
): TerminalHostEventEffects<T> {
  const effects = emptyEffects<T>();
  if (event.type === "spawned") {
    const record = records.get(event.id);
    if (record && event.pid !== undefined) {
      record.info.pid = event.pid;
    }
    return effects;
  }

  if (event.type === "data") {
    appendOutput(records, event.id, event.data, effects);
    effects.events.push({ type: "terminal.data", terminalId: event.id, data: event.data });
    return effects;
  }

  if (event.type === "exit") {
    const exitCode = event.exit_code ?? 0;
    effects.events.push({ type: "terminal.exit", terminalId: event.id, exitCode });
    markExited(records, event.id, exitCode, endedAt, effects);
    return effects;
  }

  if (event.id) {
    const data = `\r\n[pty-host error] ${event.message}\r\n`;
    appendOutput(records, event.id, data, effects);
    effects.events.push({ type: "terminal.data", terminalId: event.id, data });
  }
  return effects;
}

/** Pure state/effect port of a PTY-host process exit failing every live terminal. */
export function applyTerminalHostExit<T extends TerminalHostEventRecord>(
  records: Map<string, T>,
  endedAt: string,
): TerminalHostEventEffects<T> {
  const effects = emptyEffects<T>();
  for (const record of records.values()) {
    if (record.exited) {
      continue;
    }
    effects.events.push({ type: "terminal.exit", terminalId: record.info.id, exitCode: 1 });
    markExited(records, record.info.id, 1, endedAt, effects);
  }
  return effects;
}
