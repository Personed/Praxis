import { describe, expect, it } from "vitest";
import { resolveWindowAppearance } from "../../shared/window-appearance";
import { windowChromeOptionsFor } from "./window-options";

describe("windowChromeOptionsFor", () => {
  it("keeps macOS traffic lights native and opts into sidebar vibrancy", () => {
    expect(windowChromeOptionsFor(resolveWindowAppearance("darwin", "15.0.0"))).toMatchObject({
      titleBarStyle: "hiddenInset",
      transparent: true,
      vibrancy: "sidebar",
      visualEffectState: "followWindow",
    });
  });

  it("keeps native macOS controls with a solid window fallback", () => {
    expect(
      windowChromeOptionsFor({
        chrome: "macos",
        glass: "solid",
      }),
    ).toEqual({
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 10 },
      backgroundColor: "#131314",
      transparent: false,
    });
  });

  it("uses the native Windows controls overlay instead of drawing caption buttons", () => {
    expect(windowChromeOptionsFor(resolveWindowAppearance("win32", "10.0.22621"))).toMatchObject({
      frame: false,
      accentColor: false,
      thickFrame: true,
      titleBarStyle: "hidden",
      titleBarOverlay: { height: 36 },
      transparent: false,
      roundedCorners: true,
      backgroundMaterial: "mica",
    });
  });

  it.each([
    "10.0.19045",
    "10.0.22000",
    "unknown",
  ])("hides the system title bar without Mica on Windows %s", (version) => {
    expect(windowChromeOptionsFor(resolveWindowAppearance("win32", version))).toMatchObject({
      frame: false,
      accentColor: false,
      titleBarStyle: "hidden",
      titleBarOverlay: { height: 36 },
      backgroundMaterial: "none",
      transparent: false,
    });
  });

  it("sets visible caption colors before first paint in each Windows theme", () => {
    const host = resolveWindowAppearance("win32", "10.0.22621");
    expect(
      windowChromeOptionsFor(host, { glass: true, effectiveTheme: "dark", look: "new" }),
    ).toMatchObject({
      titleBarOverlay: { color: "#00000000", symbolColor: "#f4f4f5", height: 36 },
    });
    expect(
      windowChromeOptionsFor(host, { glass: true, effectiveTheme: "light", look: "new" }),
    ).toMatchObject({
      titleBarOverlay: { color: "#00000000", symbolColor: "#1b1d23", height: 36 },
    });
    expect(
      windowChromeOptionsFor(host, { glass: false, effectiveTheme: "light", look: "new" }),
    ).toMatchObject({
      backgroundColor: "#fbfbfc",
      backgroundMaterial: "none",
      titleBarOverlay: { color: "#fbfbfc", symbolColor: "#1b1d23", height: 36 },
      transparent: false,
      roundedCorners: true,
    });
  });

  it("uses solid client surfaces and the operating system frame without native glass", () => {
    expect(windowChromeOptionsFor(resolveWindowAppearance("linux", "6.12.0"))).toEqual({
      backgroundColor: "#131314",
      frame: true,
      transparent: false,
    });
  });

  it("retains Windows native controls and corners when Mica falls back to solid surfaces", () => {
    expect(
      windowChromeOptionsFor({
        chrome: "windows-overlay",
        glass: "solid",
      }),
    ).toMatchObject({
      frame: false,
      accentColor: false,
      thickFrame: true,
      titleBarStyle: "hidden",
      titleBarOverlay: { height: 36 },
      backgroundColor: "#0e1014",
      backgroundMaterial: "none",
      roundedCorners: true,
      transparent: false,
    });
  });
});
