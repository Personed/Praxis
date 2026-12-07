import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalEvent } from "../../shared/contracts";

const selectionMock = vi.hoisted(() => ({
  selected: new Map<object, string>(),
}));

const windowsMock = vi.hoisted(() => ({
  all: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { send: ReturnType<typeof vi.fn> };
  }>,
}));

vi.mock("../ipc/workspace-selection", () => ({
  getSelectedWorkspace: vi.fn((sender: object) => selectionMock.selected.get(sender)),
  setSelectedWorkspace: vi.fn(),
  clearSelectedWorkspace: vi.fn(),
  clearSenderWorkspaceSelection: vi.fn(),
  isWorkspaceSelected: vi.fn(),
  onWorkspaceSelection: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), {
    getAllWindows: vi.fn(() => windowsMock.all),
  }),
  nativeTheme: { themeSource: "system", on: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  Notification: vi.fn(),
  clipboard: { writeText: vi.fn() },
}));

vi.mock("../db/database", () => ({
  getDatabase: vi.fn(() => ({
    prepare: vi.fn(() => ({ run: vi.fn(), get: vi.fn(), all: vi.fn(() => []) })),
  })),
}));

function fakeWindow() {
  const webContents = { send: vi.fn() };
  const window = { isDestroyed: () => false, webContents };
  return { window, webContents };
}

function createdEvent(terminalId: string, workspaceId: string): TerminalEvent {
  return {
    type: "terminal.created",
    terminal: {
      id: terminalId,
      workspaceId,
      cwd: "/tmp",
      shell: "bash",
      cols: 80,
      rows: 24,
      status: "running",
      origin: "user",
      startedAt: new Date().toISOString(),
    },
  } as TerminalEvent;
}

describe("terminalEventWorkspaceId resolution", () => {
  it("resolves created events from the embedded terminal info", async () => {
    const { terminalEventWorkspaceId } = await import("./terminal-event-isolation");
    expect(terminalEventWorkspaceId(createdEvent("t1", "ws-a"), () => undefined)).toBe("ws-a");
  });

  it("resolves data and exit events through the terminal lookup", async () => {
    const { terminalEventWorkspaceId } = await import("./terminal-event-isolation");
    const lookup = (id: string) => (id === "t1" ? "ws-a" : undefined);
    expect(
      terminalEventWorkspaceId({ type: "terminal.data", terminalId: "t1", data: "x" }, lookup),
    ).toBe("ws-a");
    expect(
      terminalEventWorkspaceId({ type: "terminal.exit", terminalId: "t1", exitCode: 0 }, lookup),
    ).toBe("ws-a");
    expect(
      terminalEventWorkspaceId({ type: "terminal.data", terminalId: "gone", data: "x" }, lookup),
    ).toBeUndefined();
  });
});

describe("workspaceMayReceiveTerminalEvent fail-closed rules", () => {
  it("allows only an exact workspace match", async () => {
    const { workspaceMayReceiveTerminalEvent } = await import("./terminal-event-isolation");
    expect(workspaceMayReceiveTerminalEvent("ws-a", "ws-a")).toBe(true);
    expect(workspaceMayReceiveTerminalEvent("ws-a", "ws-b")).toBe(false);
    expect(workspaceMayReceiveTerminalEvent("ws-a", undefined)).toBe(false);
    expect(workspaceMayReceiveTerminalEvent(undefined, "ws-a")).toBe(false);
  });
});

describe("emitTerminalEvent delivery boundary — SEC-05 event isolation", () => {
  beforeEach(() => {
    selectionMock.selected.clear();
    windowsMock.all.length = 0;
  });

  it("delivers output only to the window bound to the owning workspace", async () => {
    const { emitTerminalEvent } = await import("./terminal-service");
    const mine = fakeWindow();
    const foreign = fakeWindow();
    const unbound = fakeWindow();
    windowsMock.all.push(mine.window, foreign.window, unbound.window);
    selectionMock.selected.set(mine.webContents, "ws-a");
    selectionMock.selected.set(foreign.webContents, "ws-b");

    emitTerminalEvent(createdEvent("t1", "ws-a"));

    expect(mine.webContents.send).toHaveBeenCalledTimes(1);
    expect(foreign.webContents.send).not.toHaveBeenCalled();
    expect(unbound.webContents.send).not.toHaveBeenCalled();
  });

  it("stops delivering to a window after it switches to another workspace", async () => {
    const { emitTerminalEvent } = await import("./terminal-service");
    const mine = fakeWindow();
    windowsMock.all.push(mine.window);
    selectionMock.selected.set(mine.webContents, "ws-a");

    emitTerminalEvent(createdEvent("t1", "ws-a"));
    expect(mine.webContents.send).toHaveBeenCalledTimes(1);

    // The user switches workspace in the same renderer: the main-owned binding
    // changes and events for the previous workspace must no longer arrive.
    selectionMock.selected.set(mine.webContents, "ws-b");
    emitTerminalEvent(createdEvent("t2", "ws-a"));
    expect(mine.webContents.send).toHaveBeenCalledTimes(1);

    // Events of the newly active workspace do arrive.
    emitTerminalEvent(createdEvent("t3", "ws-b"));
    expect(mine.webContents.send).toHaveBeenCalledTimes(2);
  });

  it("never delivers events whose owning terminal cannot be resolved", async () => {
    const { emitTerminalEvent } = await import("./terminal-service");
    const mine = fakeWindow();
    windowsMock.all.push(mine.window);
    selectionMock.selected.set(mine.webContents, "ws-a");

    emitTerminalEvent({ type: "terminal.data", terminalId: "nonexistent", data: "secret" });
    expect(mine.webContents.send).not.toHaveBeenCalled();
  });
});
