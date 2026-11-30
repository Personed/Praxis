import type { ContextItem, SkillSelection } from "../../../../shared/contracts";
import { contextItemKey } from "./contextItemKeyModel";

export type MentionEditorPart =
  | { type: "text"; text: string }
  | { type: "context"; item: ContextItem }
  | { type: "skill"; skill: SkillSelection };

/**
 * Editor content flattened in document order by the host: text nodes, `<br>`
 * breaks, and inline tokens whose id resolved to an item. Unknown tokens and
 * element boundaries are dropped by the host.
 */
export type MentionEditorNode =
  | { type: "text"; text: string }
  | { type: "break" }
  | { type: "context"; item: ContextItem }
  | { type: "skill"; skill: SkillSelection };

export type MentionEditorContent = {
  text: string;
  items: ContextItem[];
  skills: SkillSelection[];
  parts: MentionEditorPart[];
};

export const MENTION_TOKEN_SPACER = "\u00a0";

function skillKey(skill: SkillSelection): string {
  return skill.path;
}

/** Non-breaking spaces (token spacers, browser-inserted) read as plain spaces. */
export function normalizeMentionEditorText(text: string): string {
  return text.replace(/\u00a0/g, " ");
}

/** Plain text (tokens excluded, breaks → newline) plus tokens and merged text parts. */
export function readMentionEditorNodes(nodes: readonly MentionEditorNode[]): MentionEditorContent {
  let text = "";
  const items: ContextItem[] = [];
  const skills: SkillSelection[] = [];
  const parts: MentionEditorPart[] = [];
  const pushText = (value: string): void => {
    const normalized = normalizeMentionEditorText(value);
    if (!normalized) {
      return;
    }
    text += normalized;
    const last = parts.at(-1);
    if (last?.type === "text") {
      parts[parts.length - 1] = { type: "text", text: last.text + normalized };
    } else {
      parts.push({ type: "text", text: normalized });
    }
  };
  for (const node of nodes) {
    if (node.type === "text") {
      pushText(node.text);
    } else if (node.type === "break") {
      pushText("\n");
    } else if (node.type === "context") {
      items.push(node.item);
      parts.push({ type: "context", item: node.item });
    } else {
      skills.push(node.skill);
      parts.push({ type: "skill", skill: node.skill });
    }
  }
  return { text, items, skills, parts };
}

/** Identity of flat editor content, used to skip re-seeding the DOM with its own edits. */
export function mentionEditorSnapshot(
  text: string,
  items: readonly ContextItem[],
  skills: readonly SkillSelection[],
): string {
  return JSON.stringify({
    text,
    items: items.map(contextItemKey),
    skills: skills.map(skillKey),
  });
}

/** Identity of ordered editor parts; tokens compare by key, text parts verbatim. */
export function mentionEditorPartsSnapshot(parts: readonly MentionEditorPart[]): string {
  return JSON.stringify(
    parts.map((part) =>
      part.type === "context"
        ? { type: part.type, key: contextItemKey(part.item) }
        : part.type === "skill"
          ? { type: part.type, key: skillKey(part.skill) }
          : part,
    ),
  );
}

export type MentionEditorSeed = {
  value: string;
  contextItems: readonly ContextItem[];
  skills: readonly SkillSelection[];
  parts?: readonly MentionEditorPart[] | undefined;
};

/** Snapshot of controlled props; ordered parts win over flat value/items/skills. */
export function mentionEditorSeedSnapshot(seed: MentionEditorSeed): string {
  return seed.parts
    ? mentionEditorPartsSnapshot(seed.parts)
    : mentionEditorSnapshot(seed.value, seed.contextItems, seed.skills);
}

/** Whether controlled props differ from the last content the editor emitted or seeded. */
export function shouldReseedMentionEditor(
  nextSnapshot: string,
  lastSnapshot: string,
  lastPartsSnapshot: string,
): boolean {
  return nextSnapshot !== lastSnapshot && nextSnapshot !== lastPartsSnapshot;
}

/**
 * DOM nodes to seed from controlled props. Each token is followed by a
 * non-breaking spacer; without ordered parts, tokens lead and the value follows.
 */
export function mentionEditorSeedNodes(seed: MentionEditorSeed): MentionEditorNode[] {
  const nodes: MentionEditorNode[] = [];
  const spacer: MentionEditorNode = { type: "text", text: MENTION_TOKEN_SPACER };
  if (seed.parts) {
    for (const part of seed.parts) {
      if (part.type === "text") {
        nodes.push({ type: "text", text: part.text });
      } else if (part.type === "context") {
        nodes.push({ type: "context", item: part.item }, spacer);
      } else {
        nodes.push({ type: "skill", skill: part.skill }, spacer);
      }
    }
    return nodes;
  }
  for (const item of seed.contextItems) {
    nodes.push({ type: "context", item }, spacer);
  }
  for (const skill of seed.skills) {
    nodes.push({ type: "skill", skill }, spacer);
  }
  if (seed.value) {
    nodes.push({ type: "text", text: seed.value });
  }
  return nodes;
}

/** Plain-text offset where replacing `replaceLen` chars before the caret starts. */
export function mentionReplaceStart(textBeforeCaretLength: number, replaceLen: number): number {
  return Math.max(0, textBeforeCaretLength - replaceLen);
}

/**
 * Locates a plain-text offset among the editor's non-token text nodes, given
 * their lengths in document order (UTF-16 units). An offset on a boundary
 * resolves to the end of the earlier node.
 */
export function mentionTextPosition(
  textNodeLengths: readonly number[],
  target: number,
): { index: number; offset: number } | undefined {
  let seen = 0;
  for (const [index, length] of textNodeLengths.entries()) {
    if (target <= seen + length) {
      return { index, offset: Math.max(0, target - seen) };
    }
    seen += length;
  }
  return undefined;
}
