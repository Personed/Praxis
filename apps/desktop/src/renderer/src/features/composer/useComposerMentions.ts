import { useCallback, useEffect, useMemo, useState } from "react";
import type { ContextKind, ContextSuggestion } from "../../../../shared/contracts";
import {
  buildMentionRows,
  isMentionMenuOpen,
  type MentionCategoryView,
  type MentionMenuView,
  type MentionRow,
  moveMentionActiveIndex,
  normalizeMentionActiveIndex,
  getMentionQuery as parseMentionQuery,
} from "./mentionMenuModel";

export type { MentionCategoryView, MentionMenuView, MentionRow } from "./mentionMenuModel";
export { getMentionQuery, isMentionMenuOpen } from "./mentionMenuModel";

type UseComposerMentionsInput = {
  value: string;
  workspaceId: string | undefined;
  cwd: string | undefined;
};

export function useComposerMentions({ value, workspaceId, cwd }: UseComposerMentionsInput) {
  const mention = useMemo(() => parseMentionQuery(value), [value]);
  const query = mention?.query ?? "";
  const ready = Boolean(mention && workspaceId && cwd);

  const [view, setView] = useState<MentionMenuView>("root");
  const [expanded, setExpanded] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [results, setResults] = useState<ContextSuggestion[]>([]);

  // Close → reset navigation so the next @ always starts at root.
  useEffect(() => {
    if (!mention) {
      setView("root");
      setExpanded(false);
    }
  }, [mention]);

  // Fetch the active list: category results for a drill-in, or root file
  // matches at root. Routed by the explicit category (kind) the user opened.
  useEffect(() => {
    if (!ready || !workspaceId || !cwd) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const kind: ContextKind | undefined = view === "past-chat" ? "past-chat" : "file";
    void window.modus.context
      .search({ workspaceId, cwd, query, ...(view !== "root" ? { kind } : {}) })
      .then((items: ContextSuggestion[]) => {
        if (!cancelled) {
          setResults(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResults([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready, workspaceId, cwd, query, view]);

  const rows = useMemo<MentionRow[]>(
    () => buildMentionRows({ view, query, results, expanded, workspaceId }),
    [view, query, results, expanded, workspaceId],
  );

  // Keep the highlight on a selectable row whenever the list changes.
  useEffect(() => {
    setActiveIndex((index) => normalizeMentionActiveIndex(rows, index));
  }, [rows]);

  const moveActive = useCallback(
    (delta: number) => {
      setActiveIndex((index) => moveMentionActiveIndex(rows, index, delta));
    },
    [rows],
  );

  const openCategory = useCallback((target: MentionCategoryView) => {
    setExpanded(false);
    setView(target);
  }, []);

  const backToRoot = useCallback(() => {
    setExpanded(false);
    setView("root");
  }, []);

  const isOpen = isMentionMenuOpen(ready, view, rows);

  return {
    isOpen,
    mention,
    rows,
    activeIndex,
    setActiveIndex,
    moveActive,
    openCategory,
    backToRoot,
    /** True when Backspace on an empty query should pop back to root. */
    atCategoryRoot: view !== "root" && query.length === 0,
    expandMore: () => setExpanded(true),
  };
}
