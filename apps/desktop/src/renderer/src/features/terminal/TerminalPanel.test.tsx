// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TerminalInfo } from "../../../../shared/contracts";
import { TerminalPanel } from "./TerminalPanel";

const xtermMocks = vi.hoisted(() => ({
  dataHandlers: [] as Array<(data: string) => void>,
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    attachCustomKeyEventHandler() {}
    clear() {}
    dispose() {}
    focus() {}
    getSelection() {
      return "";
    }
    loadAddon() {}
    onData(callback: (data: string) => void) {
      xtermMocks.dataHandlers.push(callback);
      return { dispose() {} };
    }
    open() {}
    paste() {}
    refresh() {}
    scrollToBottom() {}
    write() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {},
}));

function installTerminalApi(listResult: TerminalInfo[]) {
  const api = {
    create: vi.fn(),
    kill: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue(listResult),
    onEvent: vi.fn(() => () => {}),
    remove: vi.fn().mockResolvedValue(undefined),
    resize: vi.fn().mockResolvedValue(undefined),
    write: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("modus", { terminal: api });
  return api;
}

function terminal(overrides: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    id: "terminal-1",
    workspaceId: "workspace-1",
    cwd: "/repo",
    shell: "/bin/bash",
    cols: 80,
    rows: 24,
    status: "running",
    origin: "user",
    startedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect() {}
      observe() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opening the terminal panel passively lists without creating default shells", async () => {
  const api = installTerminalApi([]);
  render(<TerminalPanel active cwd="/repo" workspaceId="workspace-1" />);

  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("No active terminals. Press + to start one.")).toBeTruthy();
  expect(api.create).not.toHaveBeenCalled();
});

it("restoring the open panel reconnects live terminals without creating replacements", async () => {
  const api = installTerminalApi([terminal()]);
  const view = render(<TerminalPanel active cwd="/repo" workspaceId="workspace-1" />);

  expect(await screen.findByText("bash")).toBeTruthy();
  expect(api.create).not.toHaveBeenCalled();

  view.rerender(<TerminalPanel active={false} cwd="/repo" workspaceId="workspace-1" />);
  view.rerender(<TerminalPanel active cwd="/repo" workspaceId="workspace-1" />);

  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(api.create).not.toHaveBeenCalled();
  expect(screen.getByText("bash")).toBeTruthy();
});

it("switches compact tabs without creating a shell and surfaces nonzero exit codes", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 380, 650));
  const api = installTerminalApi([
    terminal(),
    terminal({ id: "terminal-2", shell: "/bin/zsh", status: "exited", exitCode: 17 }),
  ]);
  try {
    render(<TerminalPanel active cwd="/repo" workspaceId="workspace-1" />);
    const tab = await screen.findByRole("button", { name: "2 · zsh" });
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("Exit code 17")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.write).not.toHaveBeenCalled();
    expect(api.kill).not.toHaveBeenCalled();
  } finally {
    rect.mockRestore();
  }
});

it("a hidden terminal panel mount does not even query or create terminals", () => {
  const api = installTerminalApi([]);
  render(<TerminalPanel active={false} cwd="/repo" workspaceId="workspace-1" />);

  expect(api.list).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

it("batches split emoji surrogate pairs before terminal.write", async () => {
  const api = installTerminalApi([terminal()]);
  xtermMocks.dataHandlers.length = 0;
  render(<TerminalPanel active cwd="/repo" workspaceId="workspace-1" />);

  expect(await screen.findByText("bash")).toBeTruthy();
  await waitFor(() => expect(xtermMocks.dataHandlers.length).toBeGreaterThan(0));
  const onData = xtermMocks.dataHandlers[0];
  onData?.(`echo RENDER_UNICODE_${"🚀".charAt(0)}`);
  expect(api.write).toHaveBeenCalledWith({
    terminalId: "terminal-1",
    data: "echo RENDER_UNICODE_",
  });
  onData?.("🚀".charAt(1));

  expect(api.write).toHaveBeenLastCalledWith({
    terminalId: "terminal-1",
    data: "🚀",
  });
});
