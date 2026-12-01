import type { TerminalInfo, TerminalOrigin } from "../../shared/contracts";

export type TerminalSpawnInput = {
  workspaceId: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  origin: TerminalOrigin;
  command?: string;
  title?: string;
  sessionId?: string;
  runId?: string;
  args?: string[];
};

export type SpawnHostCommand = {
  type: "spawn";
  id: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  encoding: "utf-8";
  args?: string[];
  env?: Record<string, string>;
};

/** `TerminalInfo` construction shared by interactive and agent terminal spawns. */
export function terminalInfoForSpawn(
  id: string,
  input: TerminalSpawnInput,
  startedAt: string,
): TerminalInfo {
  return {
    id,
    workspaceId: input.workspaceId,
    cwd: input.cwd,
    shell: input.shell,
    cols: input.cols,
    rows: input.rows,
    status: "running",
    origin: input.origin,
    startedAt,
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
  };
}

/** Newline-delimited host `spawn` command object, before JSON serialization. */
export function spawnHostCommand(
  id: string,
  input: TerminalSpawnInput,
  fallbackCwd: string,
  agentEnv: Record<string, string>,
): SpawnHostCommand {
  return {
    type: "spawn",
    id,
    shell: input.shell,
    cwd: input.cwd || fallbackCwd,
    cols: input.cols,
    rows: input.rows,
    // ConPTY pipe bytes are always UTF-8 (Microsoft Pseudoconsole contract).
    encoding: "utf-8",
    ...(input.args !== undefined ? { args: input.args } : {}),
    ...(input.origin === "agent" ? { env: agentEnv } : {}),
  };
}
