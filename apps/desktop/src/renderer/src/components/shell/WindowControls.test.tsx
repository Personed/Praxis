// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WindowControls } from "./WindowControls";

function installWindowApi(maximized = false) {
  const listeners = new Set<(state: { maximized: boolean }) => void>();
  const api = {
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockResolvedValue({ maximized }),
    onStateChange: vi.fn((listener: (state: { maximized: boolean }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  Object.defineProperty(window, "modus", {
    configurable: true,
    value: { window: api },
  });
  return { api, listeners };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "modus");
});

describe("WindowControls", () => {
  it("routes minimize, maximize, and close through the application window bridge", async () => {
    const { api } = installWindowApi();
    render(<WindowControls />);

    const controls = screen.getByTestId("window-controls");
    expect(controls.classList.contains("toolbar-row")).toBe(true);
    expect(controls.getAttribute("data-tauri-drag-region")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(api.minimize).toHaveBeenCalledTimes(1);
    expect(api.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(api.close).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.getState).toHaveBeenCalledTimes(1));
  });

  it("uses the restore label while maximized and follows native state events", async () => {
    const { api, listeners } = installWindowApi(true);
    render(<WindowControls />);

    expect(await screen.findByRole("button", { name: "Restore" })).toBeTruthy();
    for (const listener of listeners) listener({ maximized: false });
    expect(await screen.findByRole("button", { name: "Maximize" })).toBeTruthy();
    expect(api.onStateChange).toHaveBeenCalledTimes(1);
  });
});
