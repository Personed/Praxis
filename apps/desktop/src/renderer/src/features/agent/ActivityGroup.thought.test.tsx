// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkActivityRow } from "./ActivityGroup";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

describe("thought activity", () => {
  it("renders the settled attachment-style thought treatment with real duration", () => {
    render(
      <WorkActivityRow
        item={{
          id: "thought:1",
          type: "thought",
          text: "First plan. Next `step`",
          startedAt: 1_000,
          completedAt: 2_500,
        }}
      />,
    );

    expect(screen.getByText("Thought process")).toBeTruthy();
    expect(screen.getByText("1.5s")).toBeTruthy();
    expect(screen.getByText("First plan.")).toBeTruthy();
    expect(screen.getByText("step")).toBeTruthy();
  });

  it("keeps a streaming thought open and labels it as thinking", () => {
    const { container } = render(
      <WorkActivityRow
        item={{
          id: "thought:live",
          type: "thought",
          text: "Still reasoning",
          streaming: true,
          startedAt: Date.now(),
        }}
      />,
    );

    expect(screen.getByText("Thinking")).toBeTruthy();
    expect(screen.getByText("Still reasoning")).toBeTruthy();
    expect(
      container
        .querySelector("[data-slot='trace-collapsible-trigger']")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
  });
  it("pins an expanded capped thought to the tail and makes fades follow scroll position", () => {
    const descriptors = new Map<string, PropertyDescriptor | undefined>();
    for (const property of ["offsetHeight", "clientHeight", "scrollHeight"]) {
      descriptors.set(property, Object.getOwnPropertyDescriptor(HTMLElement.prototype, property));
    }
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return this.getAttribute("data-slot") === "thought-content" ? 400 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return this.getAttribute("data-slot") === "thought-viewport" ? 184 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return this.getAttribute("data-slot") === "thought-viewport" ? 400 : 0;
      },
    });

    try {
      const { container } = render(
        <WorkActivityRow
          item={{
            id: "thought:long",
            type: "thought",
            text: Array.from({ length: 30 }, (_, index) => `Line ${index}.`).join(" "),
            startedAt: 1_000,
            completedAt: 2_500,
          }}
        />,
      );
      const viewport = container.querySelector("[data-slot='thought-viewport']") as HTMLElement;

      fireEvent.click(
        container.querySelector("[data-slot='trace-collapsible-trigger']") as HTMLElement,
      );

      expect(viewport.scrollTop).toBe(viewport.scrollHeight);
      expect(viewport.style.maskImage).toContain("transparent 0");
      expect(viewport.style.maskImage).not.toContain("transparent 100%");

      viewport.scrollTop = 0;
      fireEvent.scroll(viewport);

      expect(viewport.style.maskImage).toContain("#000 0");
      expect(viewport.style.maskImage).toContain("transparent 100%");
    } finally {
      for (const [property, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, property, descriptor);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[property];
      }
    }
  });
});
