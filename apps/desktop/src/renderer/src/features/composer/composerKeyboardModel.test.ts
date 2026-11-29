import { describe, expect, it } from "vitest";
import { type ComposerKeyboardInput, resolveComposerKeyboardAction } from "./composerKeyboardModel";

const baseInput: ComposerKeyboardInput = {
  key: "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  composing: false,
  slashOpen: false,
  slashSelectionAvailable: false,
  mentionOpen: false,
  mentionSelectionAvailable: false,
  atMentionCategoryRoot: false,
  valueEmpty: false,
  hasSelectedSkills: false,
  hasContextItems: false,
  canCancel: false,
  canAbort: false,
  isRunning: false,
  submitting: false,
};

function resolve(input: Partial<ComposerKeyboardInput>) {
  return resolveComposerKeyboardAction({ ...baseInput, ...input });
}

describe("composer keyboard model", () => {
  it("does nothing while an IME composition is active", () => {
    expect(resolve({ key: "Enter", composing: true })).toEqual({ type: "none" });
  });

  it("uses Shift+Tab for mode cycling only when no menu is open", () => {
    expect(resolve({ key: "Tab", shiftKey: true })).toEqual({ type: "cycle-mode" });
    expect(
      resolve({ key: "Tab", shiftKey: true, slashOpen: true, slashSelectionAvailable: true }),
    ).toEqual({ type: "slash-select" });
  });

  it("routes slash menu navigation before mention navigation", () => {
    expect(resolve({ key: "ArrowDown", slashOpen: true, mentionOpen: true })).toEqual({
      type: "slash-move",
      delta: 1,
    });
    expect(resolve({ key: "ArrowUp", slashOpen: true, mentionOpen: true })).toEqual({
      type: "slash-move",
      delta: -1,
    });
  });

  it("removes trailing tokens before other slash menu keys", () => {
    expect(
      resolve({
        key: "Backspace",
        valueEmpty: true,
        hasSelectedSkills: true,
        hasContextItems: true,
        slashOpen: true,
      }),
    ).toEqual({ type: "remove-last-skill" });
    expect(
      resolve({ key: "Backspace", valueEmpty: true, hasContextItems: true, slashOpen: true }),
    ).toEqual({ type: "remove-last-context" });
  });

  it("falls through to send when slash selection is unavailable", () => {
    expect(resolve({ key: "Enter", slashOpen: true, slashSelectionAvailable: false })).toEqual({
      type: "send",
      steer: false,
    });
  });

  it("routes mention navigation, category backtracking, dismissal, and selection", () => {
    expect(resolve({ key: "ArrowDown", mentionOpen: true })).toEqual({
      type: "mention-move",
      delta: 1,
    });
    expect(resolve({ key: "Backspace", mentionOpen: true, atMentionCategoryRoot: true })).toEqual({
      type: "mention-back-to-root",
    });
    expect(resolve({ key: "Escape", mentionOpen: true })).toEqual({ type: "mention-dismiss" });
    expect(resolve({ key: "Enter", mentionOpen: true, mentionSelectionAvailable: true })).toEqual({
      type: "mention-select",
    });
  });

  it("prefers inline-edit cancel over aborting a running turn", () => {
    expect(resolve({ key: "Escape", canCancel: true, canAbort: true, isRunning: true })).toEqual({
      type: "cancel",
    });
    expect(resolve({ key: "Escape", canAbort: true, isRunning: true })).toEqual({ type: "abort" });
  });

  it("uses Ctrl+G abort only without other modifiers", () => {
    expect(resolve({ key: "g", ctrlKey: true, canAbort: true, isRunning: true })).toEqual({
      type: "abort",
    });
    expect(
      resolve({ key: "g", ctrlKey: true, altKey: true, canAbort: true, isRunning: true }),
    ).toEqual({ type: "none" });
  });

  it("sends normally or as steer when Ctrl+Enter is used while running", () => {
    expect(resolve({ key: "Enter" })).toEqual({ type: "send", steer: false });
    expect(resolve({ key: "Enter", ctrlKey: true, isRunning: true })).toEqual({
      type: "send",
      steer: true,
    });
    expect(resolve({ key: "Enter", shiftKey: true })).toEqual({ type: "none" });
  });
});
