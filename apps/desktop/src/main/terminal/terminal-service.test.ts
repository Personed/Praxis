import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hostMocks = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("node:child_process", () => ({ spawn: hostMocks.spawn }));
vi.mock("electron", () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../db/database", () => ({
  getDatabase: () => ({ prepare: () => ({ run: vi.fn(), get: vi.fn(), all: vi.fn() }) }),
}));
vi.mock("../process/managed-process-bus", () => ({ publishManagedProcessChange: vi.fn() }));

import {
  resetTerminalRolloutDiagnosticsForTest,
  terminalRolloutDiagnostics,
} from "./terminal-rollout-diagnostics";
import {
  killTerminal,
  listTerminals,
  runAgentCommand,
  shutdownTerminals,
  writeTerminal,
} from "./terminal-service";

describe("terminal-service run cancellation", () => {
  let commands: Array<{ type: string; id?: string; data?: string }>;
  const originalHostPath = process.env.MODUS_PTY_HOST_PATH;

  beforeEach(() => {
    resetTerminalRolloutDiagnosticsForTest();
    process.env.MODUS_PTY_HOST_PATH = process.execPath;
    commands = [];
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const stdin = {
      write: (line: string): boolean => {
        const command = JSON.parse(line) as { type: string; id?: string; data?: string };
        commands.push(command);
        if (command.type === "spawn" && command.id) {
          stdout.emit(
            "data",
            Buffer.from(`${JSON.stringify({ type: "spawned", id: command.id, pid: 42 })}\n`),
          );
        }
        if (command.type === "write" && command.id) {
          stdout.emit(
            "data",
            Buffer.from(`${JSON.stringify({ type: "data", id: command.id, data: "x" })}\n`),
          );
        }
        if (command.type === "kill" && command.id) {
          stdout.emit(
            "data",
            Buffer.from(`${JSON.stringify({ type: "exit", id: command.id, exit_code: 143 })}\n`),
          );
        }
        return true;
      },
    };
    const host = Object.assign(new EventEmitter(), {
      killed: false,
      stdin,
      stdout,
      stderr,
    });
    hostMocks.spawn.mockReturnValue(host as never);
  });

  afterEach(() => {
    if (originalHostPath === undefined) delete process.env.MODUS_PTY_HOST_PATH;
    else process.env.MODUS_PTY_HOST_PATH = originalHostPath;
  });

  it("kills a newly started background terminal when its tool signal aborts", async () => {
    const controller = new AbortController();
    const run = runAgentCommand({
      workspaceId: "workspace-a",
      cwd: process.cwd(),
      command: "node -e 'setTimeout(() => {}, 1000)'",
      background: true,
      sessionId: "session-a",
      runId: "run-a",
      yieldMs: 5_000,
      signal: controller.signal,
    });
    const spawn = commands.find((command) => command.type === "spawn");
    expect(spawn?.id).toBeDefined();
    writeTerminal(spawn?.id ?? "", "x");
    writeTerminal(spawn?.id ?? "", "x");

    controller.abort();

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(commands).toContainEqual({ type: "kill", id: spawn?.id });
    expect(listTerminals()).toContainEqual(
      expect.objectContaining({
        id: spawn?.id,
        sessionId: "session-a",
        runId: "run-a",
        status: "exited",
      }),
    );
    expect(terminalRolloutDiagnostics().routes["legacy-ts"]).toMatchObject({
      run: 1,
      list: 1,
      kill: 0,
    });
    expect(terminalRolloutDiagnostics().persistence).toMatchObject({
      scheduled: 1,
      coalesced: 1,
    });
    expect(terminalRolloutDiagnostics().persistence.flushes.throttle).toEqual({
      attempts: 0,
      successes: 0,
      errors: 0,
    });
    expect(terminalRolloutDiagnostics().persistence.flushes.exit).toEqual({
      attempts: 1,
      successes: 1,
      errors: 0,
    });

    shutdownTerminals();
    expect(terminalRolloutDiagnostics().persistence.flushes.shutdown).toEqual({
      attempts: 1,
      successes: 1,
      errors: 0,
    });
  });
  it("batches split emoji surrogate pairs before writing to the PTY host", async () => {
    const run = runAgentCommand({
      workspaceId: "workspace-a",
      cwd: process.cwd(),
      command: "node -e 'setTimeout(() => {}, 1000)'",
      background: true,
      yieldMs: 5_000,
    });
    const spawn = commands.find((command) => command.type === "spawn");
    expect(spawn?.id).toBeDefined();

    writeTerminal(spawn?.id ?? "", `echo RENDER_UNICODE_${"🚀".charAt(0)}`);
    expect(commands.filter((command) => command.type === "write")).toHaveLength(1);
    writeTerminal(spawn?.id ?? "", "🚀".charAt(1));
    writeTerminal(spawn?.id ?? "", " ascii\n");

    const writes = commands.filter((command) => command.type === "write");
    expect(writes[0]).toMatchObject({ id: spawn?.id, data: "echo RENDER_UNICODE_" });
    expect(writes[1]).toMatchObject({ id: spawn?.id, data: "🚀" });
    expect(writes[2]).toMatchObject({ id: spawn?.id, data: " ascii\n" });

    killTerminal(spawn?.id ?? "");
    await expect(run).resolves.toMatchObject({ status: "exited", terminalId: spawn?.id });
  });
});
