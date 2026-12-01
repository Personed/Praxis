import type { TerminalInfo, TerminalOrigin, TerminalStatus } from "../../shared/contracts";
import { sliceSince, stripAnsi } from "./terminal-output";

/** Default `readTerminal` byte budget. */
export const DEFAULT_READ_MAX_BYTES = 16 * 1024;

export type TerminalRead = {
  terminalId: string;
  status: TerminalStatus;
  origin: TerminalOrigin;
  command?: string;
  cwd: string;
  shell: string;
  pid?: number;
  exitCode?: number;
  startedAt: string;
  endedAt?: string;
  output: string;
  cursor: number;
  truncated: boolean;
};

export type TerminalReadSnapshot = {
  info: TerminalInfo;
  output: string;
  produced: number;
};

/** Whether a cursor-based read must wait for more output or process exit. */
export function terminalReadNeedsWait(
  exited: boolean,
  produced: number,
  sinceCursor: number,
): boolean {
  return !exited && produced <= sinceCursor;
}

/** The synchronous part of `readTerminal` (after any wait). */
export function terminalReadFor(
  snapshot: TerminalReadSnapshot,
  input: { sinceCursor?: number | undefined; maxBytes?: number | undefined },
): TerminalRead {
  const slice = sliceSince({
    output: snapshot.output,
    produced: snapshot.produced,
    sinceCursor: input.sinceCursor,
    maxBytes: input.maxBytes ?? DEFAULT_READ_MAX_BYTES,
  });
  const { info } = snapshot;
  return {
    terminalId: info.id,
    status: info.status,
    origin: info.origin,
    ...(info.command !== undefined ? { command: info.command } : {}),
    cwd: info.cwd,
    shell: info.shell,
    ...(info.pid !== undefined ? { pid: info.pid } : {}),
    ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
    startedAt: info.startedAt,
    ...(info.endedAt !== undefined ? { endedAt: info.endedAt } : {}),
    output: stripAnsi(slice.text),
    cursor: snapshot.produced,
    truncated: slice.truncated,
  };
}
