/**
 * Pure keyboard decision machine for the composer. React translates DOM events
 * into this input and executes the returned side effect; the ordering here is
 * the behavior contract a future Dioxus/Rust composer plugin must preserve.
 */
export type ComposerKeyboardInput = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  composing: boolean;
  slashOpen: boolean;
  slashSelectionAvailable: boolean;
  mentionOpen: boolean;
  mentionSelectionAvailable: boolean;
  atMentionCategoryRoot: boolean;
  valueEmpty: boolean;
  hasSelectedSkills: boolean;
  hasContextItems: boolean;
  canCancel: boolean;
  canAbort: boolean;
  isRunning: boolean;
  submitting: boolean;
};

export type ComposerKeyboardAction =
  | { type: "none" }
  | { type: "cycle-mode" }
  | { type: "slash-move"; delta: 1 | -1 }
  | { type: "remove-last-skill" }
  | { type: "remove-last-context" }
  | { type: "slash-dismiss" }
  | { type: "slash-select" }
  | { type: "mention-move"; delta: 1 | -1 }
  | { type: "mention-back-to-root" }
  | { type: "mention-dismiss" }
  | { type: "mention-select" }
  | { type: "cancel" }
  | { type: "abort" }
  | { type: "send"; steer: boolean };

const NONE: ComposerKeyboardAction = { type: "none" };

export function resolveComposerKeyboardAction(
  input: ComposerKeyboardInput,
): ComposerKeyboardAction {
  if (input.composing) return NONE;

  // Shift+Tab rotates Build and Plan only while no completion menu owns Tab.
  if (input.key === "Tab" && input.shiftKey && !input.slashOpen && !input.mentionOpen) {
    return { type: "cycle-mode" };
  }

  if (input.slashOpen && input.key === "ArrowDown") {
    return { type: "slash-move", delta: 1 };
  }

  // Token removal wins over the remaining slash/mention keyboard routes.
  if (input.valueEmpty && input.key === "Backspace") {
    if (input.hasSelectedSkills) return { type: "remove-last-skill" };
    if (input.hasContextItems) return { type: "remove-last-context" };
  }

  if (input.slashOpen && input.key === "ArrowUp") {
    return { type: "slash-move", delta: -1 };
  }

  if (input.slashOpen && input.key === "Escape") {
    return { type: "slash-dismiss" };
  }

  if (
    input.slashOpen &&
    (input.key === "Enter" || input.key === "Tab") &&
    input.slashSelectionAvailable
  ) {
    return { type: "slash-select" };
  }

  if (input.mentionOpen && input.key === "ArrowDown") {
    return { type: "mention-move", delta: 1 };
  }

  if (input.mentionOpen && input.key === "ArrowUp") {
    return { type: "mention-move", delta: -1 };
  }

  if (input.mentionOpen && input.atMentionCategoryRoot && input.key === "Backspace") {
    return { type: "mention-back-to-root" };
  }

  if (input.mentionOpen && input.key === "Escape") {
    return { type: "mention-dismiss" };
  }

  if (
    input.mentionOpen &&
    (input.key === "Enter" || input.key === "Tab") &&
    input.mentionSelectionAvailable
  ) {
    return { type: "mention-select" };
  }

  if (input.key === "Escape" && input.canCancel && !input.submitting) {
    return { type: "cancel" };
  }

  if (input.key === "Escape" && input.isRunning && input.canAbort) {
    return { type: "abort" };
  }

  if (
    input.ctrlKey &&
    !input.metaKey &&
    !input.altKey &&
    !input.shiftKey &&
    input.key.toLowerCase() === "g" &&
    input.isRunning &&
    input.canAbort
  ) {
    return { type: "abort" };
  }

  if (input.key === "Enter" && !input.shiftKey) {
    return { type: "send", steer: input.ctrlKey && input.isRunning };
  }

  return NONE;
}
