// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { domMax, LazyMotion } from "motion/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { NAV_RAIL_COMPACT_QUERY, NavRail, NavRailItem, navRailMotion, useNavRail } from "./NavRail";

const motionPrefs = vi.hoisted(() => ({ reduced: false }));
vi.mock("motion/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("motion/react")>()),
  useReducedMotion: () => motionPrefs.reduced,
}));
const nativeAnimation = vi.hoisted(() => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Reflect.deleteProperty(Element.prototype, "animate");
  return descriptor;
});
afterAll(() => {
  if (nativeAnimation) Object.defineProperty(Element.prototype, "animate", nativeAnimation);
});
afterEach(() => {
  cleanup();
  motionPrefs.reduced = false;
  Reflect.deleteProperty(window, "matchMedia");
});

function ExpandedProbe() {
  const { expanded } = useNavRail();
  return expanded ? <div data-testid="expanded-content">List</div> : null;
}

function renderRail({ pinned = false, onSelect = vi.fn() } = {}) {
  render(
    <LazyMotion features={domMax} strict>
      <NavRail compactMenuLabel="Menu" label="Primary navigation" pinned={pinned}>
        <NavRailItem icon={<span />} label="New message" onSelect={onSelect} />
        <NavRailItem current icon={<span />} label="Settings" onSelect={() => {}} />
        <ExpandedProbe />
      </NavRail>
      <button type="button">Main content</button>
    </LazyMotion>,
  );
  return { nav: screen.getByRole("navigation", { name: "Primary navigation" }), onSelect };
}

describe("NavRail", () => {
  it("never expands an unpinned rail from hover, focus, or drag", () => {
    const { nav } = renderRail();
    expect(nav.getAttribute("data-expanded")).toBe("false");
    expect(nav.getAttribute("data-overlay")).toBe("false");
    fireEvent.mouseEnter(nav);
    fireEvent.focus(screen.getByRole("button", { name: "New message" }));
    fireEvent.dragStart(nav);
    expect(nav.getAttribute("data-expanded")).toBe("false");
    expect(nav.getAttribute("data-overlay")).toBe("false");
    expect(screen.queryByTestId("expanded-content")).toBeNull();
  });

  it("stays expanded and in the layout only when pinned", () => {
    const { nav } = renderRail({ pinned: true });
    expect(nav.getAttribute("data-expanded")).toBe("true");
    expect(nav.getAttribute("data-overlay")).toBe("false");
    expect(nav.className).not.toContain("absolute");
    expect(screen.getByTestId("expanded-content")).toBeTruthy();
    fireEvent.mouseEnter(nav);
    fireEvent.mouseLeave(nav);
    expect(nav.getAttribute("data-expanded")).toBe("true");
  });

  it("labels items for assistive tech and keeps tooltips available while collapsed", () => {
    renderRail();
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings.getAttribute("aria-current")).toBe("page");
    expect(settings.getAttribute("title")).toBe("Settings");
    fireEvent.mouseEnter(settings);
    expect(settings.getAttribute("title")).toBe("Settings");
  });

  it("swaps movement for a short fade when the system asks for reduced motion", () => {
    const full = navRailMotion(false);
    const reduced = navRailMotion(true);
    expect(full.width).toMatchObject({ duration: 0.2 });
    expect(reduced.width).toMatchObject({ duration: 0 });
    expect(reduced.offsetX).toBe(0);
    expect(reduced.content).toMatchObject({ duration: 0.12 });

    motionPrefs.reduced = true;
    const { nav } = renderRail({ pinned: true });
    expect(nav.getAttribute("data-reduced-motion")).toBe("true");
    expect(nav.getAttribute("data-expanded")).toBe("true");
  });

  it("becomes a menu button with an overlay sheet on narrow viewports", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === NAV_RAIL_COMPACT_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    const onSelect = vi.fn();
    render(
      <LazyMotion features={domMax} strict>
        <NavRail compactMenuLabel="Menu" label="Primary navigation" pinned={false}>
          <NavRailItem icon={<span />} label="New message" onSelect={onSelect} />
          <ExpandedProbe />
        </NavRail>
      </LazyMotion>,
    );
    expect(screen.queryByRole("navigation")).toBeNull();
    const toggle = screen.getAllByRole("button", { name: "Menu" })[0] as HTMLElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav.getAttribute("data-compact")).toBe("true");
    expect(nav.getAttribute("data-overlay")).toBe("true");
    expect(screen.getByTestId("expanded-content")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => {});
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "New message" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});
