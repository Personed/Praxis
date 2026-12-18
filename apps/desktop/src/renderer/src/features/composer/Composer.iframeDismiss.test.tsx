// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "../../../../shared/contracts";
import { Composer } from "./Composer";

const MODELS: ModelInfo[] = [
  {
    id: "gpt-5",
    name: "GPT-5",
    provider: "openai",
    providerName: "OpenAI",
    available: true,
    enabled: true,
    configured: true,
    source: "builtin",
    supportsThinking: false,
    thinkingLevel: "off",
    thinkingLevels: ["off"],
  },
];

beforeEach(() => {
  Object.assign(window, {
    modus: {
      skills: { list: vi.fn(async () => []) },
      context: { search: vi.fn(async () => []) },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.lang = "en";
  document.body.innerHTML = "";
});

function renderComposer() {
  render(
    <Composer
      canSubmit
      contextItems={[]}
      cwd="/repo"
      model="gpt-5"
      models={MODELS}
      onContextChange={vi.fn()}
      onSubmit={vi.fn()}
      workspaceId="w1"
    />,
  );
  return screen.getByRole("textbox");
}

function type(editor: HTMLElement, text: string) {
  act(() => {
    editor.focus();
    editor.textContent = text;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function popup() {
  return document.querySelector("[data-composer-popup]");
}

/** What WebView2/Chromium does on a click inside an embedded preview. */
function clickIntoIframe(focusSettlesLate: boolean) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const active = vi.spyOn(document, "activeElement", "get");
  // The parent selection can be gone (or moved) once focus is inside the frame.
  window.getSelection()?.removeAllRanges();
  active.mockReturnValue(focusSettlesLate ? document.body : frame);
  act(() => {
    window.dispatchEvent(new Event("blur"));
  });
  active.mockReturnValue(frame);
  return frame;
}

describe("composer trigger menus and iframe focus", () => {
  it.each([
    ["/", "slash"],
    ["@", "mention"],
  ])("dismisses %s when focus lands in the iframe after the window blur", (trigger) => {
    vi.useFakeTimers();
    const editor = renderComposer();
    type(editor, `fix ${trigger}`);
    expect(popup()).not.toBeNull();

    clickIntoIframe(true);
    expect(popup()).not.toBeNull();
    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(popup()).toBeNull();
    expect(editor.textContent).toBe("fix ");
  });

  it("dismisses a slash query once even when blur and iframe focusin both fire", () => {
    const editor = renderComposer();
    type(editor, "fix /expl");
    expect(popup()).not.toBeNull();

    const frame = clickIntoIframe(false);
    act(() => {
      frame.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });

    expect(popup()).toBeNull();
    expect(editor.textContent).toBe("fix ");
  });

  it("does not pull focus back out of the iframe", () => {
    const editor = renderComposer();
    type(editor, "/");
    const focus = vi.spyOn(editor, "focus");

    clickIntoIframe(false);

    expect(popup()).toBeNull();
    expect(focus).not.toHaveBeenCalled();
  });

  it("localizes the placeholder from the UI language", () => {
    document.documentElement.lang = "pt-BR";
    renderComposer();
    expect(screen.getByText("O que você vai construir com o Praxis?")).toBeTruthy();
    expect(screen.queryByText("What will you build with Praxis?")).toBeNull();
  });
});
