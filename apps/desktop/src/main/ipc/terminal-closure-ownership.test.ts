import { beforeEach, describe, expect, it, vi } from "vitest";

const listTerminalsMock = vi.hoisted(() => vi.fn((): unknown[] => []));
const selectionMock = vi.hoisted(() => ({
  selected: new Map<object, string>(),
}));

const serviceOps = vi.hoisted(() => ({
  killTerminal: vi.fn(),
  removeTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  resizeTerminal: vi.fn(),
  createTerminal: vi.fn(() => ({ id: "term-new", workspaceId: "workspace-a" })),
}));

vi.mock("../terminal/terminal-service", () => ({
  listTerminals: listTerminalsMock,
  killTerminal: serviceOps.killTerminal,
  removeTerminal: serviceOps.removeTerminal,
  writeTerminal: serviceOps.writeTerminal,
  resizeTerminal: serviceOps.resizeTerminal,
  readTerminal: vi.fn(),
  createTerminal: serviceOps.createTerminal,
  runAgentCommand: vi.fn(),
  shutdownTerminals: vi.fn(),
  getTerminalOutput: vi.fn(),
  summarizeTerminals: vi.fn(),
}));

vi.mock("./workspace-selection", () => ({
  getSelectedWorkspace: vi.fn((sender: object) => selectionMock.selected.get(sender)),
  setSelectedWorkspace: vi.fn(),
  clearSelectedWorkspace: vi.fn(),
  clearSenderWorkspaceSelection: vi.fn(),
  isWorkspaceSelected: vi.fn(),
  onWorkspaceSelection: vi.fn(),
}));

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", isPackaged: false },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) =>
      ipcHandlers.set(channel, handler),
    ),
    on: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), {
    fromWebContents: vi.fn(() => ({ id: 1, isDestroyed: () => false })),
    getAllWindows: vi.fn(() => []),
  }),
  nativeTheme: { themeSource: "system", on: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  Notification: vi.fn(),
  clipboard: { writeText: vi.fn() },
}));

vi.mock("./trusted-sender", () => ({
  assertTrustedSender: vi.fn(),
  registerTrustedSender: vi.fn(),
}));

function terminal(id: string, workspaceId: string) {
  return {
    id,
    workspaceId,
    origin: "user",
    status: "running",
    shell: "bash",
    cwd: "/tmp",
    startedAt: new Date().toISOString(),
  };
}

describe("assertTerminalInSenderWorkspace — SEC-05 closure path", () => {
  const senderA = { id: "window-a" };
  const senderB = { id: "window-b" };

  beforeEach(() => {
    selectionMock.selected.clear();
    listTerminalsMock.mockReturnValue([
      terminal("term-a", "workspace-a"),
      terminal("term-b", "workspace-b"),
    ]);
  });

  it("allows terminating a terminal in the sender's own workspace", async () => {
    selectionMock.selected.set(senderA, "workspace-a");
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() => assertTerminalInSenderWorkspace(senderA, "term-a", "terminal:kill")).not.toThrow();
  });

  it("rejects terminating a terminal from another workspace", async () => {
    selectionMock.selected.set(senderA, "workspace-a");
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() => assertTerminalInSenderWorkspace(senderA, "term-b", "terminal:kill")).toThrow(
      "belongs to another workspace",
    );
  });

  it("rejects removal across workspaces even when both windows are bound", async () => {
    selectionMock.selected.set(senderA, "workspace-a");
    selectionMock.selected.set(senderB, "workspace-b");
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() => assertTerminalInSenderWorkspace(senderB, "term-a", "terminal:remove")).toThrow(
      "belongs to another workspace",
    );
    expect(() =>
      assertTerminalInSenderWorkspace(senderB, "term-b", "terminal:remove"),
    ).not.toThrow();
  });

  it("fails closed when the sender has no workspace binding", async () => {
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() => assertTerminalInSenderWorkspace(senderA, "term-a", "terminal:kill")).toThrow(
      "belongs to another workspace",
    );
  });

  it("fails closed when the sender is absent", async () => {
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() => assertTerminalInSenderWorkspace(undefined, "term-a", "terminal:kill")).toThrow(
      "belongs to another workspace",
    );
  });

  it("preserves existing behavior for unknown terminal ids", async () => {
    selectionMock.selected.set(senderA, "workspace-a");
    const { assertTerminalInSenderWorkspace } = await import("./register-app-ipc");
    expect(() =>
      assertTerminalInSenderWorkspace(senderA, "term-gone", "terminal:remove"),
    ).not.toThrow();
  });
});

describe("registered terminal IPC handlers enforce workspace closure end-to-end", () => {
  const senderA = { id: "window-a" };
  const senderB = { id: "window-b" };

  beforeEach(async () => {
    selectionMock.selected.clear();
    serviceOps.killTerminal.mockClear();
    serviceOps.removeTerminal.mockClear();
    serviceOps.writeTerminal.mockClear();
    serviceOps.resizeTerminal.mockClear();
    listTerminalsMock.mockReturnValue([
      terminal("term-a", "workspace-a"),
      terminal("term-b", "workspace-b"),
    ]);
    if (ipcHandlers.size === 0) {
      const { registerAppIpc } = await import("./register-app-ipc");
      registerAppIpc();
    }
  });

  function invoke(channel: string, sender: object, input: unknown) {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`handler for ${channel} not registered`);
    return handler({ sender }, input);
  }

  it("terminal:kill and terminal:remove deny cross-workspace ids without invoking the service", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() => invoke("terminal:kill", senderA, "term-b")).toThrow(
      "belongs to another workspace",
    );
    expect(serviceOps.killTerminal).not.toHaveBeenCalled();
    expect(() => invoke("terminal:remove", senderA, "term-b")).toThrow(
      "belongs to another workspace",
    );
    expect(serviceOps.removeTerminal).not.toHaveBeenCalled();
  });

  it("terminal:kill and terminal:remove invoke the service exactly once for same-workspace ids", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    invoke("terminal:kill", senderA, "term-a");
    expect(serviceOps.killTerminal).toHaveBeenCalledTimes(1);
    expect(serviceOps.killTerminal).toHaveBeenCalledWith("term-a");
    invoke("terminal:remove", senderA, "term-a");
    expect(serviceOps.removeTerminal).toHaveBeenCalledTimes(1);
    expect(serviceOps.removeTerminal).toHaveBeenCalledWith("term-a");
  });

  it("terminal:write invokes the service only for same-workspace user terminals", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    selectionMock.selected.set(senderB, "workspace-b");
    expect(() => invoke("terminal:write", senderA, { terminalId: "term-b", data: "ls" })).toThrow(
      "belongs to another workspace",
    );
    expect(serviceOps.writeTerminal).not.toHaveBeenCalled();
    invoke("terminal:write", senderA, { terminalId: "term-a", data: "ls" });
    expect(serviceOps.writeTerminal).toHaveBeenCalledTimes(1);
    expect(serviceOps.writeTerminal).toHaveBeenCalledWith("term-a", "ls");
  });

  it("terminal:resize invokes the service only for same-workspace user terminals", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() =>
      invoke("terminal:resize", senderA, { terminalId: "term-b", cols: 100, rows: 30 }),
    ).toThrow("belongs to another workspace");
    expect(serviceOps.resizeTerminal).not.toHaveBeenCalled();
    invoke("terminal:resize", senderA, { terminalId: "term-a", cols: 100, rows: 30 });
    expect(serviceOps.resizeTerminal).toHaveBeenCalledTimes(1);
    expect(serviceOps.resizeTerminal).toHaveBeenCalledWith("term-a", 100, 30);
  });
});

describe("terminal:list IPC is filtered to the sender's workspace", () => {
  const senderA = { id: "window-a" };
  const senderB = { id: "window-b" };

  beforeEach(async () => {
    selectionMock.selected.clear();
    listTerminalsMock.mockReturnValue([
      terminal("term-a", "workspace-a"),
      terminal("term-b", "workspace-b"),
    ]);
    if (ipcHandlers.size === 0) {
      const { registerAppIpc } = await import("./register-app-ipc");
      registerAppIpc();
    }
  });

  function invokeList(sender: object) {
    const handler = ipcHandlers.get("terminal:list");
    if (!handler) throw new Error("terminal:list handler not registered");
    return handler({ sender }) as Array<{ id: string; workspaceId: string }>;
  }

  it("returns only same-workspace terminals for a bound sender", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    const result = invokeList(senderA);
    expect(result.map((entry) => entry.id)).toEqual(["term-a"]);
  });

  it("omits terminals from every other workspace when both windows are bound", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    selectionMock.selected.set(senderB, "workspace-b");
    expect(invokeList(senderB).map((entry) => entry.id)).toEqual(["term-b"]);
    expect(invokeList(senderB).some((entry) => entry.workspaceId === "workspace-a")).toBe(false);
  });

  it("returns an empty list when the sender has no workspace binding", () => {
    expect(invokeList(senderA)).toEqual([]);
  });
});

describe("terminal:create binds to the sender window's main-owned workspace", () => {
  const senderA = { id: "window-a" };

  beforeEach(async () => {
    selectionMock.selected.clear();
    serviceOps.createTerminal.mockClear();
    if (ipcHandlers.size === 0) {
      const { registerAppIpc } = await import("./register-app-ipc");
      registerAppIpc();
    }
  });

  function invoke(channel: string, sender: object | undefined, input: unknown) {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`handler for ${channel} not registered`);
    return handler({ sender }, input);
  }

  it("allows creation in the sender's own selected workspace", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    invoke("terminal:create", senderA, { workspaceId: "workspace-a" });
    expect(serviceOps.createTerminal).toHaveBeenCalledTimes(1);
  });

  it("denies creation targeting another workspace without invoking the service", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() => invoke("terminal:create", senderA, { workspaceId: "workspace-b" })).toThrow(
      "not this window's selected workspace",
    );
    expect(serviceOps.createTerminal).not.toHaveBeenCalled();
  });

  it("fails closed when the sender has no workspace binding", () => {
    expect(() => invoke("terminal:create", senderA, { workspaceId: "workspace-a" })).toThrow(
      "not this window's selected workspace",
    );
    expect(serviceOps.createTerminal).not.toHaveBeenCalled();
  });
});
