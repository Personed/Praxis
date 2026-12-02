// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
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
});
