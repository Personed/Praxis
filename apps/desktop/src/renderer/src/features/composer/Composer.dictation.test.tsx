// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICTATION_UNSUPPORTED_REASON } from "../dictation/dictationModel";
import { FakeRecognition } from "../dictation/testRecognition";
import { Composer } from "./Composer";

function renderComposer() {
  return render(
    <Composer
      canSubmit
      contextItems={[]}
      cwd={undefined}
      isRunning={false}
      model=""
      models={[]}
      onContextChange={vi.fn()}
      onSubmit={vi.fn()}
      workspaceId={undefined}
    />,
  );
}

const editor = () => screen.getByRole("textbox");
const button = () => screen.getByTestId("composer-dictation-button");

afterEach(() => {
  cleanup();
  FakeRecognition.instances = [];
  Reflect.deleteProperty(window, "webkitSpeechRecognition");
});

describe("Composer dictation (unsupported runtime)", () => {
  it("keeps the mic visible but inert, with the precise reason", () => {
    renderComposer();
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(button().getAttribute("title")).toBe(DICTATION_UNSUPPORTED_REASON);
    fireEvent.click(button());
    expect(screen.queryByTestId("dictation-dune")).toBeNull();
    expect(document.querySelector("canvas")).toBeNull();
  });
});

describe("Composer dictation (speech recognition available)", () => {
  beforeEach(() => {
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition });
  });

  it("opens the dune while listening and inserts the transcript into the editor on stop", () => {
    renderComposer();
    fireEvent.click(button());
    expect(screen.getByTestId("dictation-dune")).toBeTruthy();
    expect(button().getAttribute("aria-pressed")).toBe("true");

    act(() =>
      FakeRecognition.latest().emit([{ transcript: "refactor the parser", isFinal: true }]),
    );
    expect(screen.getByTestId("dictation-dune").textContent).toContain("refactor");

    fireEvent.click(screen.getByRole("button", { name: "Stop dictation and insert text" }));
    expect(screen.queryByTestId("dictation-dune")).toBeNull();
    expect(editor().textContent).toBe("refactor the parser");
  });

  it("cancel drops the transcript and leaves the draft untouched", () => {
    renderComposer();
    fireEvent.click(button());
    act(() => FakeRecognition.latest().emit([{ transcript: "throw away", isFinal: true }]));
    fireEvent.click(screen.getByRole("button", { name: "Cancel dictation" }));
    expect(screen.queryByTestId("dictation-dune")).toBeNull();
    expect(editor().textContent).toBe("");
  });
});
