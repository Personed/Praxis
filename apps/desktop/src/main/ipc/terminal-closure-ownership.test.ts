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

vi.mock("electron", () => ({ app: { getPath: () => "/tmp" }, ipcMain: { handle: vi.fn() } }));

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
