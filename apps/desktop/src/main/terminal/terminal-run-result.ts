import type { TerminalInfo, TerminalStatus } from "../../shared/contracts";
import { tailText } from "./terminal-output";

export const DEFAULT_RUN_OUTPUT_BYTES = 12 * 1024;

export type RunCommandResult = {
  terminalId: string;
  status: TerminalStatus;
  background: boolean;
  /** True when a foreground command outran its yield window and was kept running. */
  timedOut: boolean;
  exitCode?: number;
  output: string;
  truncated: boolean;
  /** Cursor to pass to `readTerminal` for incremental follow-up reads. */
  cursor: number;
  /** Wall-clock time the command ran before this result was produced (ms). */
  durationMs: number;
  /** Real OS process id of the spawned shell. */
  pid?: number;
  /** Background: the process was still running at the end of the yield window. */
  alive?: boolean;
  /** Background + `readyWhen`: a readiness signal was satisfied. */
  ready?: boolean;
  /** Human-readable readiness signal. */
  readySignal?: string;
  /** Returned an already-running terminal instead of spawning a duplicate. */
  reused?: boolean;
  /** `readyWhen.port` was already in use before spawn. */
  portInUse?: number;
};

export type RunCommandSnapshot = {
  info: TerminalInfo;
  rendered: string;
  produced: number;
  background: boolean;
  outputBytes?: number | undefined;
  durationMs: number;
};

/** Pure `runAgentCommand` result projection shared with the Rust terminal core. */
export function runCommandResultFor(
  snapshot: RunCommandSnapshot,
  extra: Partial<RunCommandResult> = {},
): RunCommandResult {
  const tail = tailText(snapshot.rendered, snapshot.outputBytes ?? DEFAULT_RUN_OUTPUT_BYTES);
  return {
    terminalId: snapshot.info.id,
    status: snapshot.info.status,
    background: snapshot.background,
    timedOut: false,
    ...(snapshot.info.exitCode !== undefined ? { exitCode: snapshot.info.exitCode } : {}),
    output: tail.text,
    truncated: tail.truncated,
    cursor: snapshot.produced,
    durationMs: snapshot.durationMs,
    ...(snapshot.info.pid !== undefined ? { pid: snapshot.info.pid } : {}),
    ...extra,
  };
}
