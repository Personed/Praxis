import type { ContextItem, ContextKind, ContextSuggestion } from "../../../../shared/contracts";

/** A drill-in category in the @ menu (lists results when opened). */
export type MentionCategoryView = "file" | "past-chat" | "terminal";
export type MentionMenuView = "root" | MentionCategoryView;

/**
 * One rendered row of the @ menu. The pure model owns row construction and
 * keyboard navigation so the eventual Dioxus port can preserve behavior without
 * depending on React hooks.
 */
export type MentionRow =
  | { row: "header"; id: string; label: string }
  | { row: "nav"; id: string; label: string; icon: ContextKind; target: MentionCategoryView }
  | {
      row: "add";
      id: string;
      label: string;
      detail?: string;
      icon: ContextKind;
      item: ContextItem;
    }
  | { row: "more"; id: string; label: string };

/** Fixed top entries of the @ root menu (Cursor parity). Data-driven. */
const ROOT_NAV: ReadonlyArray<{ label: string; icon: ContextKind; target: MentionCategoryView }> = [
  { label: "Files & Folders", icon: "folder", target: "file" },
  { label: "Past Chats", icon: "past-chat", target: "past-chat" },
  { label: "Terminals", icon: "terminal", target: "terminal" },
];

/** How many category results to show before the "Show N more" row. */
export const MENTION_PAGE_SIZE = 3;
/** How many file matches to inline in the root menu. */
export const MENTION_ROOT_FILE_MATCHES = 3;

/** Active when the text immediately before the caret ends in `@token`. */
export function getMentionQuery(value: string): { start: number; query: string } | undefined {
  const match = /(?:^|\s)@([^\s]*)$/.exec(value);
  if (!match || match.index === undefined) {
    return undefined;
  }
  return { start: match.index + match[0].indexOf("@"), query: match[1] ?? "" };
}

export function rowIsSelectable(row: MentionRow): boolean {
  return row.row !== "header";
}

export function isMentionMenuOpen(
  ready: boolean,
  view: MentionMenuView,
  rows: MentionRow[],
): boolean {
  return ready && (view !== "root" || rows.some(rowIsSelectable));
}

function suggestionRow(item: ContextSuggestion): MentionRow {
  return {
    row: "add",
    id: item.id,
    label: item.label,
    detail: item.detail,
    icon: item.type,
    item: item.item,
  };
}

/** Project search results and navigation state into the flat menu rows. */
export function buildMentionRows(input: {
  view: MentionMenuView;
  query: string;
  results: readonly ContextSuggestion[];
  expanded: boolean;
  workspaceId: string | undefined;
}): MentionRow[] {
  const { view, query, results, expanded, workspaceId } = input;
  const needle = query.toLowerCase();
  if (view === "root") {
    const out: MentionRow[] = [];
    const branch: MentionRow = {
      row: "add",
      id: "branch",
      label: "Branch",
      detail: "Use current branch diff as context",
      icon: "git-diff",
      item: { type: "git-diff", mode: "branch" },
    };
    const browser: MentionRow = {
      row: "add",
      id: "browser",
      label: "Browser",
      detail: "Enable browser tools",
      icon: "browser",
      item: { type: "browser", ...(workspaceId ? { workspaceId } : {}) },
    };
    for (const entry of [branch, browser]) {
      if (!needle || entry.label.toLowerCase().includes(needle)) {
        out.push(entry);
      }
    }
    for (const item of results.slice(0, MENTION_ROOT_FILE_MATCHES)) {
      out.push(suggestionRow(item));
    }
    for (const nav of ROOT_NAV) {
      if (!needle || nav.label.toLowerCase().includes(needle)) {
        out.push({
          row: "nav",
          id: `nav:${nav.target}`,
          label: nav.label,
          icon: nav.icon,
          target: nav.target,
        });
      }
    }
    return out;
  }

  const header =
    view === "past-chat" ? "Past Chats" : view === "terminal" ? "Terminals" : "Files & Folders";
  const out: MentionRow[] = [{ row: "header", id: "header", label: header }];
  const shown = expanded ? results : results.slice(0, MENTION_PAGE_SIZE);
  for (const item of shown) {
    out.push(suggestionRow(item));
  }
  if (!expanded && results.length > MENTION_PAGE_SIZE) {
    out.push({ row: "more", id: "more", label: `Show ${results.length - MENTION_PAGE_SIZE} more` });
  }
  return out;
}

/** Keep keyboard highlight on a selectable row after the row list changes. */
export function normalizeMentionActiveIndex(rows: readonly MentionRow[], index: number): number {
  const row = rows[index];
  if (row && rowIsSelectable(row)) {
    return index;
  }
  return rows.findIndex(rowIsSelectable);
}

/** Move keyboard highlight cyclically, skipping non-selectable header rows. */
export function moveMentionActiveIndex(
  rows: readonly MentionRow[],
  index: number,
  delta: number,
): number {
  const count = rows.length;
  if (count === 0) return 0;
  let next = index;
  for (let step = 0; step < count; step += 1) {
    next = (next + delta + count) % count;
    const row = rows[next];
    if (row && rowIsSelectable(row)) {
      return next;
    }
  }
  return index;
}

/**
 * Context search for the open menu: root asks for file matches without a kind,
 * a drill-in asks for its category. `undefined` while the menu cannot search.
 */
export function mentionSearchRequest(input: {
  ready: boolean;
  workspaceId: string | undefined;
  cwd: string | undefined;
  query: string;
  view: MentionMenuView;
}): { workspaceId: string; cwd: string; query: string; kind?: ContextKind } | undefined {
  const { ready, workspaceId, cwd, query, view } = input;
  if (!ready || !workspaceId || !cwd) {
    return undefined;
  }
  const kind: ContextKind =
    view === "past-chat" ? "past-chat" : view === "terminal" ? "terminal" : "file";
  return { workspaceId, cwd, query, ...(view !== "root" ? { kind } : {}) };
}

/** True when Backspace on an empty query should pop back to root. */
export function isMentionCategoryRoot(view: MentionMenuView, query: string): boolean {
  return view !== "root" && query.length === 0;
}
