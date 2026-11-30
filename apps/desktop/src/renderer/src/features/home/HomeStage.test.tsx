// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("motion/react", () => ({ useReducedMotion: () => motion.reduced }));

import { HomeStage } from "./HomeStage";

beforeEach(() => {
  document.documentElement.lang = "pt-BR";
  document.documentElement.setAttribute("data-theme", "dark");
});

afterEach(() => {
  cleanup();
  motion.reduced = false;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.lang = "";
});

describe("home stage", () => {
  it("replaces the DOOM game with a decorative backdrop and keeps navigation", () => {
    const onToggleSidebar = vi.fn();
    render(<HomeStage sidebarOpen={false} onToggleSidebar={onToggleSidebar} />);

    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector(".home-stage-drag")?.hasAttribute("data-tauri-drag-region")).toBe(
      true,
    );
    expect(screen.getByTestId("home-ascii-backdrop").getAttribute("aria-hidden")).toBe("true");

    const navigation = screen.getByRole("button", { name: "Abrir navegação" });
    expect(navigation.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(navigation);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });

  it("follows the light / dark theme live", async () => {
    render(<HomeStage sidebarOpen onToggleSidebar={vi.fn()} />);
    const backdrop = screen.getByTestId("home-ascii-backdrop");
    expect(backdrop.dataset.themeTone).toBe("dark");

    await act(async () => {
      document.documentElement.setAttribute("data-theme", "light");
      await Promise.resolve();
    });
    expect(backdrop.dataset.themeTone).toBe("light");
  });

  it("holds a still frame under reduced motion", () => {
    motion.reduced = true;
    render(<HomeStage sidebarOpen={false} onToggleSidebar={vi.fn()} />);
    expect(screen.getByTestId("home-ascii-backdrop").dataset.motion).toBe("still");
  });

  it("keeps the backdrop mounted while the route is inactive", () => {
    const onToggleSidebar = vi.fn();
    const { rerender } = render(
      <HomeStage active={false} sidebarOpen={false} onToggleSidebar={onToggleSidebar} />,
    );
    const backdrop = screen.getByTestId("home-ascii-backdrop");
    expect(backdrop.dataset.renderer).toBeUndefined();
    rerender(<HomeStage sidebarOpen={false} onToggleSidebar={onToggleSidebar} />);
    expect(screen.getByTestId("home-ascii-backdrop")).toBe(backdrop);
  });
});
