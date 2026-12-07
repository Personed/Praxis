import { beforeEach, describe, expect, it, vi } from "vitest";

const listTerminalsMock = vi.hoisted(() => vi.fn((): unknown[] => []));
const selectionMock = vi.hoisted(() => ({
  selected: new Map<object, string>(),
}));

vi.mock("../terminal/terminal-service", () => ({
  listTerminals: listTerminalsMock,
  killTerminal: vi.fn(),
  removeTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  resizeTerminal: vi.fn(),
  readTerminal: vi.fn(),
  createTerminal: vi.fn(),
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
  BrowserWindow: vi.fn(),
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

  it("terminal:kill and terminal:remove deny cross-workspace ids through the registered handler", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() => invoke("terminal:kill", senderA, "term-b")).toThrow(
      "belongs to another workspace",
    );
    expect(() => invoke("terminal:remove", senderA, "term-b")).toThrow(
      "belongs to another workspace",
    );
  });

  it("terminal:kill and terminal:remove allow same-workspace ids through the registered handler", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() => invoke("terminal:kill", senderA, "term-a")).not.toThrow();
    expect(() => invoke("terminal:remove", senderA, "term-a")).not.toThrow();
  });

  it("terminal:write denies cross-workspace and allows same-workspace user terminals through the registered handler", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    selectionMock.selected.set(senderB, "workspace-b");
    expect(() => invoke("terminal:write", senderA, { terminalId: "term-b", data: "ls" })).toThrow(
      "belongs to another workspace",
    );
    expect(() =>
      invoke("terminal:write", senderA, { terminalId: "term-a", data: "ls" }),
    ).not.toThrow();
  });

  it("terminal:resize denies cross-workspace and allows same-workspace user terminals through the registered handler", () => {
    selectionMock.selected.set(senderA, "workspace-a");
    expect(() =>
      invoke("terminal:resize", senderA, { terminalId: "term-b", cols: 100, rows: 30 }),
    ).toThrow("belongs to another workspace");
    expect(() =>
      invoke("terminal:resize", senderA, { terminalId: "term-a", cols: 100, rows: 30 }),
    ).not.toThrow();
  });
});
