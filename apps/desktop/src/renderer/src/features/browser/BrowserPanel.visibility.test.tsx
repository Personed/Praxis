// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeSurfaceProvider, useSuppressNativeSurface } from "../../components/ui/nativeSurface";
import { BrowserViewport } from "./BrowserPanel";

type HideCall = { tabId: string; hiddenState?: string };

const browserApi = {
  show: vi.fn().mockResolvedValue({}),
  hide: vi.fn().mockResolvedValue({}),
  setBounds: vi.fn().mockResolvedValue({}),
};

function hideCalls(): HideCall[] {
  return browserApi.hide.mock.calls.map(([input]) => input as HideCall);
}

function Overlay() {
  useSuppressNativeSurface();
  return null;
}

function Harness({ overlayOpen }: { overlayOpen: boolean }) {
  return (
    <NativeSurfaceProvider>
      <BrowserViewport active tabId="tab-1" />
      {overlayOpen ? <Overlay /> : null}
    </NativeSurfaceProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { modus: unknown }).modus = { browser: browserApi };
  // happy-dom reports zero-sized boxes; the visibility machine only shows a
  // view whose host measured non-zero, so pin a realistic rect.
  Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return {
      left: 10,
      top: 10,
      right: 810,
      bottom: 610,
      width: 800,
      height: 600,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    } as DOMRect;
  };
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
});

afterEach(() => {
  cleanup();
});

describe("BrowserViewport overlay causal visibility ordering", () => {
  it("emits the causal panel_suppressed_by_overlay hide as the FIRST hide when suppression enters", async () => {
    const view = render(<Harness overlayOpen={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(browserApi.show).toHaveBeenCalled();
    expect(hideCalls()).toHaveLength(0);

    browserApi.hide.mockClear();
    view.rerender(<Harness overlayOpen={true} />);
    await act(async () => {
      await Promise.resolve();
    });

    const calls = hideCalls();
    expect(calls.length).toBeGreaterThan(0);
    // The first hide of the suppression transition carries the causal state —
    // never a generic hiddenState-less call that would be misclassified as
    // native_set_visible_false.
    expect(calls[0]).toEqual({ tabId: "tab-1", hiddenState: "panel_suppressed_by_overlay" });
    // No hiddenState-less hide occurs anywhere in this transition.
    expect(calls.every((call) => call.hiddenState === "panel_suppressed_by_overlay")).toBe(true);
  });

  it("re-shows with overlayRemoved and fresh bounds when suppression lifts", async () => {
    const view = render(<Harness overlayOpen={true} />);
    await act(async () => {
      await Promise.resolve();
    });
    browserApi.show.mockClear();
    browserApi.hide.mockClear();

    view.rerender(<Harness overlayOpen={false} />);
    await act(async () => {
      await Promise.resolve();
    });

    const showInputs = browserApi.show.mock.calls.map(
      ([input]) => input as Record<string, unknown>,
    );
    expect(showInputs.length).toBeGreaterThan(0);
    const restore = showInputs.at(-1) as {
      tabId: string;
      overlayRemoved?: boolean;
      bounds?: { width: number; height: number };
    };
    expect(restore.tabId).toBe("tab-1");
    expect(restore.overlayRemoved).toBe(true);
    expect(restore.bounds?.width).toBeGreaterThan(0);
    expect(restore.bounds?.height).toBeGreaterThan(0);
  });

  it("keeps the native hiddenState-less hide for genuine teardown without overlay suppression", async () => {
    const view = render(<Harness overlayOpen={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    browserApi.hide.mockClear();

    view.unmount();
    const calls = hideCalls();
    expect(calls).toEqual([{ tabId: "tab-1" }]);
  });

  it("classifies the suppression-entry transition causally even across a simultaneous tab switch", async () => {
    function SwitchHarness({ overlayOpen, tabId }: { overlayOpen: boolean; tabId: string }) {
      return (
        <NativeSurfaceProvider>
          <BrowserViewport active tabId={tabId} />
          {overlayOpen ? <Overlay /> : null}
        </NativeSurfaceProvider>
      );
    }
    const view = render(<SwitchHarness overlayOpen={false} tabId="tab-1" />);
    await act(async () => {
      await Promise.resolve();
    });
    browserApi.hide.mockClear();

    view.rerender(<SwitchHarness overlayOpen={true} tabId="tab-2" />);
    await act(async () => {
      await Promise.resolve();
    });

    const calls = hideCalls();
    expect(calls.length).toBeGreaterThan(0);
    // At the tab-switch commit suppression is not yet in force (the overlay's
    // lease is acquired in its own layout effect), so hiding the old tab IS a
    // genuine native teardown — correctly classified without hiddenState.
    expect(calls[0]).toEqual({ tabId: "tab-1" });
    // When suppression then enters, the causal hide for the new tab carries
    // panel_suppressed_by_overlay and no hiddenState-less hide targets it.
    const tab2Calls = calls.filter((call) => call.tabId === "tab-2");
    expect(tab2Calls.length).toBeGreaterThan(0);
    expect(tab2Calls[0]).toEqual({ tabId: "tab-2", hiddenState: "panel_suppressed_by_overlay" });
    expect(tab2Calls.every((call) => call.hiddenState === "panel_suppressed_by_overlay")).toBe(
      true,
    );
  });
});
