// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { domMax, LazyMotion } from "motion/react";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  NAV_RAIL_COLLAPSED_WIDTH,
  NAV_RAIL_COMPACT_QUERY,
  NAV_RAIL_EXPANDED_WIDTH,
  NavRail,
} from "../ui/NavRail";
import { APP_RAIL_WIDTH } from "./AppRail";
import {
  appSidebarReservedWidth,
  readSidebarPinned,
  SIDEBAR_PINNED_KEY,
  writeSidebarPinned,
} from "./AppSidebar";

type NavRailInput = {
  pinned: boolean;
  compact: boolean;
  sheetOpen: boolean;
  pointerInside: boolean;
  keyboardFocus: boolean;
  held: boolean;
};

type NavRailLayout = {
  navMounted: boolean;
  expanded: boolean;
  overlay: boolean;
  floating: boolean;
  width: number;
};

type Fixture = {
  version: number;
  cases: (
    | { name: string; operation: "reservedWidth"; input: { pinned: boolean }; expected: number }
    | { name: string; operation: "readPinned"; input: { stored: string | null }; expected: boolean }
    | { name: string; operation: "writePinned"; input: { pinned: boolean }; expected: string }
    | { name: string; operation: "navRail"; input: NavRailInput; expected: NavRailLayout }
  )[];
};

// Happy DOM's WAAPI differs from browsers; Motion falls back to its JS animator.
const nativeAnimation = (() => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Reflect.deleteProperty(Element.prototype, "animate");
  return descriptor;
})();
afterAll(() => {
  if (nativeAnimation) Object.defineProperty(Element.prototype, "animate", nativeAnimation);
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  Reflect.deleteProperty(window, "matchMedia");
});

function stubCompactViewport(compact: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: compact && query === NAV_RAIL_COMPACT_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

async function renderedNavRail(
  input: NavRailInput,
  expectedWidth: number,
): Promise<NavRailLayout | { navMounted: false }> {
  stubCompactViewport(input.compact);
  const { container } = render(
    <LazyMotion features={domMax} strict>
      <NavRail compactMenuLabel="Menu" label="Primary navigation" pinned={input.pinned}>
        <button type="button">Rail action</button>
      </NavRail>
    </LazyMotion>,
  );
  if (input.sheetOpen) fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  const nav = container.ownerDocument.querySelector<HTMLElement>("nav");
  if (!nav) return { navMounted: false };
  if (input.pointerInside) fireEvent.mouseEnter(nav);
  if (input.keyboardFocus) {
    fireEvent.keyDown(window, { key: "Tab" });
    fireEvent.focusIn(screen.getByRole("button", { name: "Rail action" }));
  }
  if (input.held) fireEvent.dragStart(nav);
  // Width is animated; wait for the settled frame the contract describes.
  await waitFor(() => expect(nav.style.width).toBe(`${expectedWidth}px`));
  return {
    navMounted: true,
    expanded: nav.getAttribute("data-expanded") === "true",
    overlay: nav.getAttribute("data-overlay") === "true",
    floating: nav.classList.contains("absolute"),
    width: Number.parseFloat(nav.style.width),
  };
}

describe("shell layout shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/shell-layout.cases.json"),
      "utf8",
    ),
  ) as Fixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases).toHaveLength(21);
  });

  it("keeps the shared width constants", () => {
    expect([APP_RAIL_WIDTH, NAV_RAIL_COLLAPSED_WIDTH, NAV_RAIL_EXPANDED_WIDTH]).toEqual([
      68, 68, 260,
    ]);
    expect(SIDEBAR_PINNED_KEY).toBe("modus.sidebar.pinned");
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, async () => {
      switch (testCase.operation) {
        case "reservedWidth":
          expect(appSidebarReservedWidth(testCase.input.pinned)).toBe(testCase.expected);
          return;
        case "readPinned":
          if (testCase.input.stored !== null) {
            window.localStorage.setItem(SIDEBAR_PINNED_KEY, testCase.input.stored);
          }
          expect(readSidebarPinned()).toBe(testCase.expected);
          return;
        case "writePinned":
          writeSidebarPinned(testCase.input.pinned);
          expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe(testCase.expected);
          return;
        case "navRail": {
          const actual = await renderedNavRail(testCase.input, testCase.expected.width);
          expect(actual).toEqual(
            testCase.expected.navMounted ? testCase.expected : { navMounted: false },
          );
        }
      }
    });
  }
});
