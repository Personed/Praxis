import { IconX } from "@tabler/icons-react";
import {
  type ClipboardEvent,
  forwardRef,
  type KeyboardEvent,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ContextItem, SkillSelection } from "../../../../shared/contracts";
import { cn } from "../../lib/cn";
import { SkillTokenContent, TokenContent } from "./composerTokens";
import {
  type MentionEditorNode,
  type MentionEditorPart,
  mentionEditorPartsSnapshot,
  mentionEditorSeedNodes,
  mentionEditorSeedSnapshot,
  mentionEditorSnapshot,
  mentionReplaceStart,
  mentionTextPosition,
  readMentionEditorNodes,
  shouldReseedMentionEditor,
} from "./mentionEditorModel";

export type { MentionEditorPart } from "./mentionEditorModel";

export type MentionEditorHandle = {
  focus(): void;
  clear(): void;
  /** Replace `replaceLen` chars before the caret (the "@query") with an inline token. */
  insertContextToken(item: ContextItem, replaceLen: number): void;
  insertSkillToken(skill: SkillSelection, replaceLen: number): void;
  /** Replace all content with plain text (slash-command prefix seeding). */
  setText(text: string): void;
  insertText(text: string, replaceLen?: number): void;
  deleteBeforeCaret(replaceLen: number): void;
  /**
   * Remove the open menu's trigger text (e.g. `/query`) ending at the caret last
   * reported through `onChange`, even when focus/selection already left the editor.
   * Returns false (and changes nothing) when that text is no longer there.
   */
  dismissTrigger(trigger: string, options?: { focus?: boolean }): boolean;
};

type MentionEditorProps = {
  className?: string;
  value: string;
  contextItems: ContextItem[];
  skills: SkillSelection[];
  parts?: MentionEditorPart[] | undefined;
  /** Fired on every edit with the plain text (tokens excluded) + inline tokens in order. */
  onChange(
    text: string,
    items: ContextItem[],
    skills: SkillSelection[],
    textBeforeCaret: string,
    parts: MentionEditorPart[],
  ): void;
  onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
  onPaste(event: ClipboardEvent<HTMLDivElement>): void;
};

type InlineToken =
  | { kind: "context"; item: ContextItem }
  | { kind: "skill"; skill: SkillSelection };

function textPositionAt(
  root: HTMLElement,
  target: number,
): { node: Text; offset: number } | undefined {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      return parent?.closest("[data-token-id]")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push(node);
  }
  const position = mentionTextPosition(
    nodes.map((node) => (node.textContent ?? "").length),
    target,
  );
  const node = position ? nodes[position.index] : undefined;
  return position && node ? { node, offset: position.offset } : undefined;
}

/**
 * A contenteditable composer input where @-mentions are inline, atomic
 * (`contenteditable=false`) tokens — so a reference reads as part of the line,
 * e.g. `⎇Branch what is this?` (Cursor parity). The element is uncontrolled
 * (React never rewrites it mid-edit, which would fight the caret/IME); edits are
 * read out of the DOM on input and reported via `onChange`.
 */
export const MentionEditor = forwardRef<MentionEditorHandle, MentionEditorProps>(
  function MentionEditor(
    { className, value, contextItems, skills, parts, onChange, onKeyDown, onPaste },
    ref,
  ) {
    const elementRef = useRef<HTMLDivElement>(null);
    // Inline tokens can't carry an object in the DOM, so the element holds an id
    // and the item lives here, keyed by that id.
    const tokensRef = useRef<Map<string, InlineToken>>(new Map());
    const composingRef = useRef(false);
    const lastSnapshotRef = useRef("");
    const lastPartsSnapshotRef = useRef("");
    // Text offset of the caret at the last `onChange`, the caret menus were computed from.
    const lastCaretOffsetRef = useRef<number | undefined>(undefined);

    const textFromNode = useCallback((node: Node): string => {
      let text = "";
      const walk = (current: Node): void => {
        for (const child of Array.from(current.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) {
            text += (child.textContent ?? "").replace(/\u00a0/g, " ");
          } else if (child instanceof HTMLElement) {
            if (child.dataset.tokenId) {
              continue;
            }
            if (child.tagName === "BR") {
              text += "\n";
            } else {
              walk(child);
            }
          } else {
            walk(child);
          }
        }
      };
      walk(node);
      return text;
    }, []);

    /** Read text (tokens excluded, `<br>` → newline) + tokens in document order. */
    const read = useCallback((): {
      text: string;
      items: ContextItem[];
      skills: SkillSelection[];
      parts: MentionEditorPart[];
    } => {
      const root = elementRef.current;
      if (!root) {
        return { text: "", items: [], skills: [], parts: [] };
      }
      const nodes: MentionEditorNode[] = [];
      const walk = (node: Node): void => {
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) {
            nodes.push({ type: "text", text: child.textContent ?? "" });
          } else if (child instanceof HTMLElement) {
            const tokenId = child.dataset.tokenId;
            if (tokenId) {
              const token = tokensRef.current.get(tokenId);
              if (token?.kind === "context") {
                nodes.push({ type: "context", item: token.item });
              } else if (token?.kind === "skill") {
                nodes.push({ type: "skill", skill: token.skill });
              }
            } else if (child.tagName === "BR") {
              nodes.push({ type: "break" });
            } else {
              walk(child);
            }
          }
        }
      };
      walk(root);
      return readMentionEditorNodes(nodes);
    }, []);

    const textBeforeCaret = useCallback((): string => {
      const root = elementRef.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.rangeCount === 0) {
        return read().text;
      }
      const range = sel.getRangeAt(0);
      if (!root.contains(range.startContainer)) {
        return read().text;
      }
      const before = document.createRange();
      before.selectNodeContents(root);
      before.setEnd(range.startContainer, range.startOffset);
      return textFromNode(before.cloneContents());
    }, [read, textFromNode]);

    const selectionInRoot = useCallback((): boolean => {
      const root = elementRef.current;
      const sel = window.getSelection();
      return Boolean(
        root && sel && sel.rangeCount > 0 && root.contains(sel.getRangeAt(0).startContainer),
      );
    }, []);

    const emit = useCallback((): void => {
      const { text, items, skills, parts } = read();
      // Drop map entries whose tokens were deleted from the DOM.
      const liveIds = new Set(
        Array.from(elementRef.current?.querySelectorAll("[data-token-id]") ?? []).map(
          (el) => (el as HTMLElement).dataset.tokenId,
        ),
      );
      for (const id of tokensRef.current.keys()) {
        if (!liveIds.has(id)) {
          tokensRef.current.delete(id);
        }
      }
      lastSnapshotRef.current = mentionEditorSnapshot(text, items, skills);
      lastPartsSnapshotRef.current = mentionEditorPartsSnapshot(parts);
      const beforeCaret = textBeforeCaret();
      lastCaretOffsetRef.current = selectionInRoot() ? beforeCaret.length : undefined;
      onChange(text, items, skills, beforeCaret, parts);
    }, [read, onChange, selectionInRoot, textBeforeCaret]);

    const buildToken = useCallback((token: InlineToken): HTMLElement => {
      const id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`;
      tokensRef.current.set(id, token);
      const span = document.createElement("span");
      span.dataset.tokenId = id;
      span.contentEditable = "false";
      span.className = "group/token mr-0.5 inline-flex select-none items-center align-baseline";
      span.innerHTML = renderToStaticMarkup(
        <>
          {token.kind === "context" ? (
            <TokenContent item={token.item} />
          ) : (
            <SkillTokenContent skill={token.skill} />
          )}
          <button
            aria-label="Remove token"
            className="inline-flex w-0 items-center justify-center overflow-hidden rounded-sm text-link/70 opacity-0 transition-[width,opacity] hover:bg-chip group-hover/token:ml-0.5 group-hover/token:w-3.5 group-hover/token:opacity-100"
            data-token-remove="true"
            type="button"
          >
            <IconX size={10} stroke={2.1} />
          </button>
        </>,
      );
      return span;
    }, []);

    const replaceBeforeCaret = useCallback(
      (replaceLen: number, nodes: Node[]): void => {
        const root = elementRef.current;
        const sel = window.getSelection();
        if (!root || !sel || sel.rangeCount === 0) return;
        let range = sel.getRangeAt(0);
        if (!root.contains(range.startContainer)) return;
        if (replaceLen > 0) {
          const before = document.createRange();
          before.selectNodeContents(root);
          before.setEnd(range.startContainer, range.startOffset);
          const start = textPositionAt(
            root,
            mentionReplaceStart(textFromNode(before.cloneContents()).length, replaceLen),
          );
          if (start) {
            const deleteRange = document.createRange();
            deleteRange.setStart(start.node, start.offset);
            deleteRange.setEnd(range.startContainer, range.startOffset);
            deleteRange.deleteContents();
            range = deleteRange;
          } else if (range.startContainer.nodeType === Node.TEXT_NODE) {
            const offset = range.startOffset;
            range.setStart(range.startContainer, Math.max(0, offset - replaceLen));
            range.deleteContents();
          }
        }
        const last = nodes.at(-1);
        if (nodes.length > 0) {
          const fragment = document.createDocumentFragment();
          for (const node of nodes) {
            fragment.append(node);
          }
          range.insertNode(fragment);
        }
        if (last) {
          range.setStartAfter(last);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        root.focus();
        emit();
      },
      [emit, textFromNode],
    );

    const insertInlineToken = useCallback(
      (token: InlineToken, replaceLen: number): void => {
        const el = buildToken(token);
        replaceBeforeCaret(replaceLen, [el, document.createTextNode("\u00a0")]);
      },
      [buildToken, replaceBeforeCaret],
    );

    const partsSnapshot = parts ? mentionEditorPartsSnapshot(parts) : undefined;

    useLayoutEffect(() => {
      const nextSnapshot =
        partsSnapshot ?? mentionEditorSeedSnapshot({ value, contextItems, skills });
      if (
        !shouldReseedMentionEditor(
          nextSnapshot,
          lastSnapshotRef.current,
          lastPartsSnapshotRef.current,
        )
      ) {
        return;
      }
      const root = elementRef.current;
      if (!root) {
        return;
      }
      root.innerHTML = "";
      tokensRef.current.clear();
      for (const node of mentionEditorSeedNodes({ value, contextItems, skills, parts })) {
        root.append(
          node.type === "text"
            ? document.createTextNode(node.text)
            : node.type === "context"
              ? buildToken({ kind: "context", item: node.item })
              : node.type === "skill"
                ? buildToken({ kind: "skill", skill: node.skill })
                : document.createElement("br"),
        );
      }
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      lastSnapshotRef.current = nextSnapshot;
      lastPartsSnapshotRef.current = nextSnapshot;
    }, [buildToken, contextItems, parts, partsSnapshot, skills, value]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => elementRef.current?.focus(),
        clear: () => {
          if (elementRef.current) {
            elementRef.current.innerHTML = "";
          }
          tokensRef.current.clear();
          lastSnapshotRef.current = mentionEditorSnapshot("", [], []);
          lastPartsSnapshotRef.current = mentionEditorPartsSnapshot([]);
          onChange("", [], [], "", []);
        },
        setText: (text: string) => {
          const root = elementRef.current;
          if (!root) return;
          root.textContent = text;
          tokensRef.current.clear();
          // Caret to end.
          const range = document.createRange();
          range.selectNodeContents(root);
          range.collapse(false);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          emit();
        },
        insertText: (text: string, replaceLen = 0) => {
          const root = elementRef.current;
          root?.focus();
          const sel = window.getSelection();
          if (
            root &&
            sel &&
            (sel.rangeCount === 0 || !root.contains(sel.getRangeAt(0).startContainer))
          ) {
            const end = document.createRange();
            end.selectNodeContents(root);
            end.collapse(false);
            sel.removeAllRanges();
            sel.addRange(end);
          }
          replaceBeforeCaret(replaceLen, [document.createTextNode(text)]);
        },
        deleteBeforeCaret: (replaceLen: number) => replaceBeforeCaret(replaceLen, []),
        dismissTrigger: (trigger: string, options?: { focus?: boolean }) => {
          const root = elementRef.current;
          if (!root || trigger.length === 0) return false;
          const caret = selectionInRoot() ? textBeforeCaret().length : lastCaretOffsetRef.current;
          if (caret === undefined || caret < trigger.length) return false;
          const start = textPositionAt(root, caret - trigger.length);
          const end = textPositionAt(root, caret);
          if (!start || !end) return false;
          const range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          if (textFromNode(range.cloneContents()) !== trigger) return false;
          range.deleteContents();
          if (options?.focus !== false) root.focus();
          emit();
          // Without focus the selection stays outside the editor; keep the caret where the trigger was.
          lastCaretOffsetRef.current ??= caret - trigger.length;
          return true;
        },
        insertContextToken: (item: ContextItem, replaceLen: number) =>
          insertInlineToken({ kind: "context", item }, replaceLen),
        insertSkillToken: (skill: SkillSelection, replaceLen: number) =>
          insertInlineToken({ kind: "skill", skill }, replaceLen),
      }),
      [
        emit,
        insertInlineToken,
        onChange,
        replaceBeforeCaret,
        selectionInRoot,
        textBeforeCaret,
        textFromNode,
      ],
    );

    return (
      // biome-ignore lint/a11y/useSemanticElements: contentEditable rich composer cannot be a native input/textarea
      <div
        className={cn(
          "scroll-thin max-h-[260px] overflow-y-auto whitespace-pre-wrap break-words outline-none",
          className,
        )}
        contentEditable
        onCompositionEnd={() => {
          composingRef.current = false;
          emit();
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onInput={() => {
          if (!composingRef.current) {
            emit();
          }
        }}
        onKeyDown={onKeyDown}
        onMouseDown={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          const remove = target?.closest("[data-token-remove]");
          if (remove) {
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          const remove = target?.closest("[data-token-remove]");
          const token = remove?.closest("[data-token-id]");
          if (token) {
            event.preventDefault();
            token.remove();
            emit();
          }
        }}
        onPaste={onPaste}
        ref={elementRef}
        role="textbox"
        suppressContentEditableWarning
        tabIndex={0}
      />
    );
  },
);
