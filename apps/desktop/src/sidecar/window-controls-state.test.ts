import { describe, expect, it } from "vitest";
import { BrowserWindow } from "./electron-shim";

describe("BrowserWindow native window state projection", () => {
  it("updates state and emits factual transitions", () => {
    const window = new BrowserWindow();
    const events: string[] = [];
    for (const event of ["minimize", "restore", "hide", "show", "blur", "focus"] as const) {
      window.on(event, () => events.push(event));
    }

    window.applyNativeWindowState({
      maximized: true,
      minimized: true,
      visible: true,
      focused: false,
    });
    expect(window.isMinimized()).toBe(true);
    expect(window.isMaximized()).toBe(true);
    expect(window.isFocused()).toBe(false);
    expect(events).toContain("minimize");
    expect(events).toContain("blur");

    window.applyNativeWindowState({
      maximized: false,
      minimized: false,
      visible: false,
      focused: false,
    });
    expect(window.isMinimized()).toBe(false);
    expect(window.isVisible()).toBe(false);
    expect(events).toContain("restore");
    expect(events).toContain("hide");
  });
});
