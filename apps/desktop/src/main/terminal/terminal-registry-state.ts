import type { TerminalEvent, TerminalInfo } from "../../shared/contracts";
import { tailText } from "./terminal-output";

/** Cap retained exited terminals so agent history doesn't grow unbounded. */
export const MAX_EXITED_RETAINED = 40;
/** Cap on the raw output kept for agent reads. */
export const MAX_AGENT_OUTPUT_BYTES = 1024 * 1024;

export type TerminalRegistrationEffects = {
  events: TerminalEvent[];
  managedProcessChanged: boolean;
};

type TerminalRegistrationState = {
  info: TerminalInfo;
};

/** Register a freshly spawned terminal before the caller sends the host spawn command. */
export function insertTerminalRecord<T extends TerminalRegistrationState>(
  records: Map<string, T>,
  record: T,
): TerminalRegistrationEffects {
  records.set(record.info.id, record);
  return {
    events: [{ type: "terminal.created", terminal: { ...record.info } }],
    managedProcessChanged: true,
  };
}

export type TerminalOutputState = {
  text: string;
  produced: number;
};

/** Append raw PTY bytes to the capped incremental-read buffer. */
export function appendTerminalOutput(
  output: TerminalOutputState,
  data: string,
  maxBytes = MAX_AGENT_OUTPUT_BYTES,
): TerminalOutputState {
  return {
    text: tailText(output.text + data, maxBytes).text,
    produced: output.produced + Buffer.byteLength(data, "utf8"),
  };
}

type TerminalExitState = {
  exited: boolean;
  info: Pick<TerminalInfo, "id" | "endedAt">;
};

/** Oldest exited terminal ids beyond the retention cap, in insertion order for ties. */
export function terminalIdsToPrune<T extends TerminalExitState>(
  records: Iterable<T>,
  maxRetained = MAX_EXITED_RETAINED,
): string[] {
  const exited = [...records].filter((record) => record.exited);
  exited.sort((a, b) => (a.info.endedAt ?? "").localeCompare(b.info.endedAt ?? ""));
  return exited.slice(0, Math.max(0, exited.length - maxRetained)).map((record) => record.info.id);
}

type TerminalUserReuseState = {
  info: Pick<TerminalInfo, "id" | "workspaceId" | "origin" | "status" | "cwd">;
};

/** First running user terminal for implicit-cwd creation reuse, in insertion order. */
export function findRunningUserTerminalRecord<T extends TerminalUserReuseState>(
  records: Iterable<T>,
  workspaceId: string,
  cwd: string,
): T | undefined {
  for (const record of records) {
    if (
      record.info.workspaceId === workspaceId &&
      record.info.origin === "user" &&
      record.info.status === "running" &&
      record.info.cwd === cwd
    ) {
      return record;
    }
  }
  return undefined;
}
