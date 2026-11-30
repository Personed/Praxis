// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DoomHome } from "./DoomHome";

afterEach(cleanup);

describe("DOOM home compact layout", () => {
  it("keeps navigation and every control available to assistive technology", () => {
    render(<DoomHome sidebarOpen={false} onToggleSidebar={vi.fn()} />);
    const frame = screen.getByTitle("DOOM Web Wide");
    expect(frame.getAttribute("src")).toMatch(/\/doom\.html$/);
    expect(frame.getAttribute("allow")).toBe("autoplay");
    expect(frame.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-pointer-lock",
    );

    expect(screen.getByRole("button", { name: "Open navigation" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Game volume" }).getAttribute("aria-valuenow")).toBe(
      "50",
    );
    expect(screen.getByRole("group", { name: "Game volume" })).toBeTruthy();
    expect(screen.getByText("Move")).toBeTruthy();
    expect(screen.getByText("Aim")).toBeTruthy();
    expect(screen.getByText("Shoot")).toBeTruthy();
    expect(screen.getByText("Interact")).toBeTruthy();
    expect(screen.getByText("Run")).toBeTruthy();
    expect(screen.getByText("Release mouse")).toBeTruthy();
  });

  it("renders Portuguese copy when the UI locale is Portuguese", () => {
    document.documentElement.lang = "pt-BR";
    render(<DoomHome sidebarOpen={false} onToggleSidebar={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Abrir navegação" })).toBeTruthy();
    expect(screen.getByText("Mover")).toBeTruthy();
    document.documentElement.lang = "en";
  });

  it("keeps the game frame mounted while the route is inactive", () => {
    const onToggleSidebar = vi.fn();
    const { rerender } = render(
      <DoomHome active={false} sidebarOpen={false} onToggleSidebar={onToggleSidebar} />,
    );
    const frame = screen.getByTitle("DOOM Web Wide");
    rerender(<DoomHome sidebarOpen={false} onToggleSidebar={onToggleSidebar} />);
    expect(screen.getByTitle("DOOM Web Wide")).toBe(frame);
  });
});
