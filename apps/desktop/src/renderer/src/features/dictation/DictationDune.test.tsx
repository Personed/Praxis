// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DictationDune } from "./DictationDune";

afterEach(cleanup);

function renderDune(props: Partial<Parameters<typeof DictationDune>[0]> = {}) {
  const onStop = vi.fn();
  const onCancel = vi.fn();
  render(
    <DictationDune
      levelRef={{ current: 0.5 }}
      onCancel={onCancel}
      onStop={onStop}
      phase="listening"
      seconds={65}
      words={[]}
      {...props}
    />,
  );
  return { onStop, onCancel };
}

describe("DictationDune", () => {
  it("shows the placeholder, status and clock while listening", () => {
    renderDune();
    expect(screen.getByText("Start speaking…")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Listening");
    expect(screen.getByText("1:05")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Dictation" }).querySelector("canvas")).toBeTruthy();
  });

  it("renders each word as its own animated token", () => {
    renderDune({ words: ["ship", "it"] });
    const words = document.querySelectorAll(".dictation-dune__word");
    expect(Array.from(words, (node) => node.textContent)).toEqual(["ship", "it"]);
    expect(screen.getByText("ship it").className).toBe("sr-only");
  });

  it("wires stop and cancel", () => {
    const { onStop, onCancel } = renderDune();
    fireEvent.click(screen.getByRole("button", { name: "Stop dictation and insert text" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel dictation" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows errors and hides stop once recognition has ended", () => {
    renderDune({ phase: "error", error: { key: "dictation.error.audioCapture" } });
    expect(screen.getByRole("status").textContent).toBe("No microphone was found.");
    expect(screen.queryByRole("button", { name: "Stop dictation and insert text" })).toBeNull();
  });
});
