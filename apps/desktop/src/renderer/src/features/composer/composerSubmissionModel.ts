import type {
  AgentMode,
  ContextItem,
  PromptDelivery,
  PromptImageAttachment,
  SkillSelection,
} from "../../../../shared/contracts";
import type { MentionEditorPart } from "./MentionEditor";
import type { ComposerImage } from "./useComposerImages";

export type ComposerDraft = {
  value: string;
  images: ComposerImage[];
  selectedSkills: SkillSelection[];
  parts?: MentionEditorPart[] | undefined;
};

export type ComposerDraftUpdate = ComposerDraft | ((current: ComposerDraft) => ComposerDraft);

export function createEmptyComposerDraft(): ComposerDraft {
  return { value: "", images: [], selectedSkills: [] };
}

function inlinePartLabel(part: MentionEditorPart): string | undefined {
  if (part.type === "context") {
    // Design marks keep a short in-flow label. Every other context kind is shown
    // via chips; the model payload travels on `context[]` IPC — omit from body.
    if (part.item.type === "design-element") {
      return (
        part.item.element.componentName || part.item.element.tagName || part.item.element.label
      );
    }
    if (part.item.type === "design-annotation") {
      return part.item.annotation.label;
    }
    return "";
  }
  if (part.type === "skill") {
    return `skill:${part.skill.name}`;
  }
  return undefined;
}

export function messageFromParts(parts: MentionEditorPart[] | undefined, fallback: string): string {
  if (!parts || parts.length === 0) {
    return fallback;
  }
  return parts
    .map((part) => {
      if (part.type === "text") {
        return part.text;
      }
      const label = inlinePartLabel(part);
      if (label === "") {
        return "";
      }
      return `[${label ?? "context"}]`;
    })
    .join("")
    .replace(/\u00a0/g, " ")
    .trim();
}

export function isDraftSnapshot(current: ComposerDraft, submitted: ComposerDraft): boolean {
  return (
    current.value === submitted.value &&
    current.images === submitted.images &&
    current.selectedSkills === submitted.selectedSkills &&
    current.parts === submitted.parts
  );
}

export function isContextSnapshot(current: ContextItem[], submitted: ContextItem[]): boolean {
  return (
    current.length === submitted.length && current.every((item, index) => item === submitted[index])
  );
}

export function shouldResetSubmittedDraft(input: {
  current: ComposerDraft;
  submitted: ComposerDraft;
  submittedDraftIsCurrent: boolean;
}): boolean {
  return input.submittedDraftIsCurrent && isDraftSnapshot(input.current, input.submitted);
}

export type ComposerSubmissionPayload = {
  message: string;
  contextItems: ContextItem[];
  delivery: PromptDelivery | undefined;
  attachments?: PromptImageAttachment[] | undefined;
  skills?: SkillSelection[] | undefined;
  mode: AgentMode;
};

/**
 * Build the exact payload accepted by the host, or null when the current
 * composer state must not submit. The fallback text contract matters because
 * providers reject empty text blocks.
 */
export function buildComposerSubmission(input: {
  draft: ComposerDraft;
  contextItems: ContextItem[];
  attachments: PromptImageAttachment[];
  delivery: PromptDelivery | undefined;
  mode: AgentMode;
  canSubmit: boolean;
  submissionInFlight: boolean;
  modelSelected: boolean;
}): ComposerSubmissionPayload | null {
  const { draft, contextItems, attachments, mode, delivery } = input;
  const value = draft.value;
  const hasText = value.trim().length > 0;
  const hasImages = draft.images.length > 0;
  const hasSelectedSkills = draft.selectedSkills.length > 0;
  const hasContent = hasText || hasImages || contextItems.length > 0 || hasSelectedSkills;
  if (!hasContent || !input.canSubmit || input.submissionInFlight || !input.modelSelected) {
    return null;
  }

  const message = hasText
    ? messageFromParts(draft.parts, value.trim())
    : hasSelectedSkills
      ? "Use the selected skill(s)."
      : hasImages
        ? "See the attached image(s)."
        : "Use the selected context.";

  return {
    message,
    contextItems,
    delivery,
    attachments: attachments.length > 0 ? attachments : undefined,
    skills: draft.selectedSkills.length > 0 ? draft.selectedSkills : undefined,
    mode,
  };
}
