// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { jumpToMessageInContainer } from "./threadSummaryJump";

describe("jumpToMessageInContainer", () => {
  it("scrolls to the matching assistant message and temporarily highlights it", () => {
    vi.useFakeTimers();
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    document.body.innerHTML = `
      <div id="root">
        <div data-message-id="older"></div>
        <div data-message-id="answer-final"></div>
      </div>`;
    const root = document.getElementById("root") as HTMLElement;
    const target = document.querySelector('[data-message-id="answer-final"]') as HTMLElement;

    expect(jumpToMessageInContainer(root, "answer-final")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(target.getAttribute("data-summary-jump-target")).toBe("");

    vi.advanceTimersByTime(1600);
    expect(target.hasAttribute("data-summary-jump-target")).toBe(false);
    vi.useRealTimers();
  });

  it("uses no smooth motion under reduced motion and returns false for a missing target", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    });
    document.body.innerHTML = `<div id="root"><div data-message-id="answer-final"></div></div>`;
    const root = document.getElementById("root") as HTMLElement;

    expect(jumpToMessageInContainer(root, "answer-final")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    expect(jumpToMessageInContainer(root, "missing")).toBe(false);
  });
});
