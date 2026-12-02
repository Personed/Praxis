// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TerminalInfo } from "../../../../shared/contracts";
import { TerminalPanel } from "./TerminalPanel";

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
    onData() {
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

it("a hidden terminal panel mount does not even query or create terminals", () => {
  const api = installTerminalApi([]);
  render(<TerminalPanel active={false} cwd="/repo" workspaceId="workspace-1" />);

  expect(api.list).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});
