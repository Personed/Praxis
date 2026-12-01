import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalInfo } from "../../shared/contracts";
import type { AppProcessInfo } from "./app-process-service";

const mocks = vi.hoisted(() => ({
  useReverse: false,
  listTerminalsReverse: vi.fn(),
  killTerminalReverse: vi.fn(),
  listTerminalsLocal: vi.fn(),
  killTerminalLocal: vi.fn(),
  listApps: vi.fn(),
  killApp: vi.fn(),
  isAppId: vi.fn(),
}));

vi.mock("../terminal/terminal-reverse-owner", () => ({
  terminalReverseOperationsFromEnv: () =>
    mocks.useReverse
      ? {
          listTerminals: mocks.listTerminalsReverse,
          killTerminal: mocks.killTerminalReverse,
        }
      : undefined,
}));

vi.mock("../terminal/terminal-service", () => ({
  listTerminals: mocks.listTerminalsLocal,
  killTerminal: mocks.killTerminalLocal,
}));

vi.mock("./app-process-service", () => ({
  isAppId: mocks.isAppId,
  killApp: mocks.killApp,
  listApps: mocks.listApps,
}));

const { killManagedProcess, listManagedProcesses } = await import("./managed-process-facade");

function terminal(overrides: Partial<TerminalInfo>): TerminalInfo {
  return {
    id: "terminal-1",
    workspaceId: "workspace-1",
    cwd: "/repo",
    shell: "/bin/zsh",
    cols: 80,
    rows: 24,
    status: "running",
    origin: "agent",
    sessionId: "session-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function app(overrides: Partial<AppProcessInfo>): AppProcessInfo {
  return {
    id: "app-1",
    pid: 42,
    command: "/bin/app",
    args: [],
    cwd: "/repo",
    name: "App",
    workspaceId: "workspace-1",
    sessionId: "session-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "running",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.useReverse = false;
  vi.clearAllMocks();
  mocks.listTerminalsLocal.mockReturnValue([]);
  mocks.listApps.mockReturnValue([]);
  mocks.isAppId.mockReturnValue(false);
});

describe("managed-process facade reverse compatibility", () => {
  it("keeps using the local terminal service when reverse ownership is not configured", async () => {
    mocks.listTerminalsLocal.mockReturnValue([terminal({ id: "local-terminal" })]);

    const result = await listManagedProcesses({ sessionId: "session-1", origin: "agent" });

    expect(result.map((process) => process.id)).toEqual(["local-terminal"]);
    expect(mocks.listTerminalsLocal).toHaveBeenCalledOnce();
    expect(mocks.listTerminalsReverse).not.toHaveBeenCalled();
  });

  it("uses reverse terminal ownership while preserving terminals-before-apps order", async () => {
    mocks.useReverse = true;
    mocks.listTerminalsReverse.mockResolvedValue([terminal({ id: "terminal-tie" })]);
    mocks.listApps.mockReturnValue([app({ id: "app-tie" })]);

    const result = await listManagedProcesses({ sessionId: "session-1", origin: "agent" });

    expect(result.map((process) => process.id)).toEqual(["terminal-tie", "app-tie"]);
    expect(mocks.listTerminalsReverse).toHaveBeenCalledOnce();
    expect(mocks.listTerminalsLocal).not.toHaveBeenCalled();
  });

  it("preserves kill true-by-registry-existence even when reverse kill returns false", async () => {
    mocks.useReverse = true;
    mocks.listTerminalsReverse.mockResolvedValue([
      terminal({ id: "exited-terminal", status: "exited", exitCode: 0 }),
    ]);
    mocks.killTerminalReverse.mockResolvedValue(false);

    await expect(killManagedProcess("exited-terminal")).resolves.toBe(true);

    expect(mocks.killTerminalReverse).toHaveBeenCalledExactlyOnceWith("exited-terminal");
  });

  it("returns false for a terminal unknown to the reverse registry", async () => {
    mocks.useReverse = true;
    mocks.listTerminalsReverse.mockResolvedValue([]);

    await expect(killManagedProcess("missing-terminal")).resolves.toBe(false);

    expect(mocks.killTerminalReverse).not.toHaveBeenCalled();
  });
});
