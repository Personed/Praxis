import { Menu } from "@base-ui/react/menu";
import {
  IconCheck,
  IconChevronRight,
  IconCopy,
  IconDots,
  IconExternalLink,
  IconFile,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconFolders,
  IconLoader2,
  IconSearch,
} from "@tabler/icons-react";
import { m, useMotionValue, useReducedMotion } from "motion/react";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ContextItem,
  FileEntry,
  FileReadResult,
  FilesChangeEvent,
} from "../../../../shared/contracts";
import { type CodeSelectionRange, CodeViewer } from "../../components/code/CodeViewer";
import { EmptyState } from "../../components/ui/Panel";
import { Tooltip } from "../../components/ui/Tooltip";
import { cn } from "../../lib/cn";
import {
  animatePanelWidth,
  MOTION_DURATION,
  MOTION_EASE,
  panelWidthMotion,
} from "../../lib/motion";
import { beginResizeGesture, endResizeGesture } from "../../lib/resizeGesture";
import { useWidthTier } from "../../lib/useWidthTier";
import { ContextModules } from "../contextual/ContextModules";
import { MarkdownExcerptPreview } from "../preview/MarkdownExcerptPreview";
import { PreviewHost } from "../preview/PreviewHost";
import { materialIconForEntry } from "./fileIcons";
import { type FilesTextFn, useFilesText } from "./filesI18n";
import {
  clampTreeWidth,
  DEFAULT_TREE_WIDTH,
  editableFileContent,
  type FlatNode,
  fileBreadcrumbModel,
  fileNameOf,
  fileRowPaddingLeft,
  filesChangeEventMatches,
  filesOpenDecision,
  filesRevealDecision,
  filesSwitchDecision,
  fileTreeListState,
  fileViewerMode,
  filterFileRows,
  flattenFileTree,
  isFilesDraftDirty,
  isFilesWatchEcho,
  isMarkdownPath,
  joinWorkspacePath,
  openFileAffected,
  parentFilesPath,
  revealAncestorDirs,
} from "./filesPanelModel";
import { hasLiveFilesWatch } from "./hasLiveFilesWatch";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";

/**
 * VS-Code-style file panel: a lazy directory tree on the left, Monaco editor
 * on the right for code (Markdown still uses the shared renderer).
 *
 * The tree column is resizable (drag the divider) and collapsible (the folder
 * toggle in the toolbar animates its width to 0 and back), mirroring the
 * Inspector's own motion-value resize so dragging never re-renders the tree.
 *
 * Lazy by design — only the root and the children of expanded folders are ever
 * fetched/mounted, so a large repo stays smooth without a virtualization layer.
 */

type FilesPanelProps = {
  workspaceId?: string | undefined;
  cwd: string | undefined;
  onAddToChat?: ((item: ContextItem) => void) | undefined;
  /** Absolute or workspace-relative path to open (from chat file chips). */
  revealPath?: string | undefined;
  /** Cleared by parent after reveal is consumed so the same path can re-trigger. */
  onRevealConsumed?: (() => void) | undefined;
  /** Line to open `revealPath` at (C2.1); `key` changes per request. */
  revealLine?: { line: number; key: number } | undefined;
  /** Room / UI locale tag; falls back to the renderer locale (C6.1). */
  locale?: string | undefined;
};

/** A switch away from a dirty file, waiting on Save / Discard / Cancel (C2.2). */
type PendingSwitch = { proceed: () => void };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TREE_TRANSITION = { duration: MOTION_DURATION.emphasized, ease: MOTION_EASE.gentle };

export function FilesPanel({
  workspaceId,
  cwd,
  onAddToChat,
  revealPath,
  onRevealConsumed,
  revealLine,
  locale,
}: FilesPanelProps) {
  const t = useFilesText(locale);
  const [panelRef, tier] = useWidthTier<HTMLDivElement>({ md: 600, lg: 800 });
  const compact = tier === "sm";
  // Read at reveal time (the reveal effect is keyed on the path only).
  const revealLineRef = useRef(revealLine);
  revealLineRef.current = revealLine;
  const [lineTarget, setLineTarget] = useState<{ line: number; key: number } | undefined>();
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);
  const [childrenByPath, setChildrenByPath] = useState<Map<string, FileEntry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<FileReadResult | undefined>();
  /** Disk snapshot after last successful read/write — dirty iff draft !== this. */
  const [savedContent, setSavedContent] = useState<string | undefined>();
  const [draftContent, setDraftContent] = useState<string | undefined>();
  const [fileError, setFileError] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const [wordWrap, setWordWrap] = useState(false);
  /** Reveal of the open dirty file kept the draft: the line may have moved. */
  const [keptDraftNotice, setKeptDraftNotice] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | undefined>();
  const [switchError, setSwitchError] = useState<string | undefined>();
  const [switchBusy, setSwitchBusy] = useState(false);

  const dirty = isFilesDraftDirty(selectedFile !== undefined, savedContent, draftContent);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  // Read via ref: the parent passes an inline callback, which must not re-run
  // the reveal effect (that would re-read / re-prompt on every parent render).
  const onRevealConsumedRef = useRef(onRevealConsumed);
  onRevealConsumedRef.current = onRevealConsumed;

  // Tree width as a motion value (live drag writes straight to the DOM, no React
  // re-render per frame) + the committed width that the open animation targets.
  const [treeOpen, setTreeOpen] = useState(true);
  const [treeWidth, setTreeWidth] = useState(DEFAULT_TREE_WIDTH);
  const treeW = useMotionValue(DEFAULT_TREE_WIDTH);
  // Tree content opacity: stays 1 under full motion (the width clips it); under
  // reduced motion the width snaps and the content fades (lib/motion.ts).
  const treeContentOpacity = useMotionValue(1);
  const reducedMotion = useReducedMotion() ?? false;
  const treeMotion = useMemo(
    () => panelWidthMotion({ width: TREE_TRANSITION }, reducedMotion),
    [reducedMotion],
  );
  const dragRef = useRef<{ x: number; width: number } | null>(null);
  const latestWidthRef = useRef(DEFAULT_TREE_WIDTH);
  const resizeHandleRef = useRef<HTMLButtonElement | null>(null);
  const selectedPathRef = useRef<string | undefined>(undefined);
  const childrenKeysRef = useRef<string[]>([]);
  const savedContentRef = useRef<string | undefined>(undefined);
  selectedPathRef.current = selectedFile?.path;
  childrenKeysRef.current = [...childrenByPath.keys()];
  savedContentRef.current = savedContent;

  // Animate the column open/closed; never re-animate mid-drag (pointer owns it).
  useEffect(() => {
    if (dragRef.current) {
      return;
    }
    const controls = animatePanelWidth(treeW, treeContentOpacity, {
      open: treeOpen,
      openWidth: treeWidth,
      motion: treeMotion,
    });
    return () => controls.stop();
  }, [treeOpen, treeWidth, treeW, treeContentOpacity, treeMotion]);

  // Never strand the body cursor/selection if the divider unmounts mid-drag.
  useEffect(
    () => () => {
      if (dragRef.current) {
        endResizeGesture(document.body, resizeHandleRef.current);
        dragRef.current = null;
      }
    },
    [],
  );

  // (Re)load the root whenever the workspace changes; reset all tree state.
  useEffect(() => {
    setRootEntries([]);
    setChildrenByPath(new Map());
    setExpanded(new Set());
    setSelectedFile(undefined);
    setSavedContent(undefined);
    setDraftContent(undefined);
    setFileError(undefined);
    setKeptDraftNotice(false);
    setPendingSwitch(undefined);
    setSwitchError(undefined);
    if (!cwd) {
      return;
    }
    let active = true;
    void window.modus.files
      .list({ cwd })
      .then((entries: FileEntry[]) => {
        if (active) {
          setRootEntries(entries);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cwd]);

  // Live workspace sync. Conflict policy: disk / AI wins — overwrite dirty drafts.
  // Preload may lag renderer HMR (Electron must restart to refresh contextBridge).
  // Missing watch API must degrade to snapshot mode — never crash the shell.
  useEffect(() => {
    if (!cwd) {
      return;
    }
    const filesApi = window.modus.files;
    if (!hasLiveFilesWatch(filesApi)) {
      return;
    }
    let watchedRoot: string | undefined;
    let cancelled = false;
    void filesApi.watch(cwd).then((root: string) => {
      if (!cancelled) {
        watchedRoot = root;
      }
    });
    const off = filesApi.onChanged((event: FilesChangeEvent) => {
      if (!filesChangeEventMatches(event.cwd, watchedRoot, cwd)) {
        return;
      }

      void (async () => {
        try {
          const nextRoot = await window.modus.files.list({ cwd });
          if (cancelled) {
            return;
          }
          setRootEntries(nextRoot);

          const dirs = childrenKeysRef.current;
          if (dirs.length > 0) {
            const results = await Promise.all(
              dirs.map(async (dir) => {
                try {
                  const entries = await window.modus.files.list({ cwd, dir });
                  return [dir, entries] as const;
                } catch {
                  return [dir, [] as FileEntry[]] as const;
                }
              }),
            );
            if (cancelled) {
              return;
            }
            setChildrenByPath((prev) => {
              const next = new Map(prev);
              for (const [dir, entries] of results) {
                if (next.has(dir)) {
                  next.set(dir, entries);
                }
              }
              return next;
            });
          }

          const openPath = selectedPathRef.current;
          if (!openPath || !openFileAffected(openPath, event.paths)) {
            return;
          }
          try {
            const file = await window.modus.files.read({ cwd, path: openPath });
            if (cancelled) {
              return;
            }
            // Skip echo of our own write / no-op disk bursts so post-save keystrokes
            // are not clobbered. Real external edits change content vs last snapshot.
            if (isFilesWatchEcho(file, savedContentRef.current)) {
              return;
            }
            const nextText = editableFileContent(file);
            // Out of scope for C2.2: disk / AI still wins over a dirty draft here.
            setSelectedFile(file);
            setSavedContent(nextText);
            setDraftContent(nextText);
            setFileError(undefined);
            setKeptDraftNotice(false);
          } catch (error: unknown) {
            if (cancelled) {
              return;
            }
            setSelectedFile(undefined);
            setSavedContent(undefined);
            setDraftContent(undefined);
            setFileError(error instanceof Error ? error.message : String(error));
          }
        } catch {
          // list failed — leave UI as-is for this burst
        }
      })();
    });
    return () => {
      cancelled = true;
      off();
      void filesApi.unwatch(cwd);
    };
  }, [cwd]);

  function startResize(event: PointerEvent<HTMLButtonElement>): void {
    event.preventDefault();
    dragRef.current = { x: event.clientX, width: treeWidth };
    latestWidthRef.current = treeWidth;
    resizeHandleRef.current = event.currentTarget;
    event.currentTarget.setPointerCapture(event.pointerId);
    beginResizeGesture(document.body, event.currentTarget);
  }

  function resize(event: PointerEvent<HTMLButtonElement>): void {
    if (!dragRef.current) {
      return;
    }
    // Tree is on the left, so dragging the divider right widens it.
    const next = clampTreeWidth(dragRef.current.width, dragRef.current.x, event.clientX);
    latestWidthRef.current = next;
    treeW.set(next);
  }

  function stopResize(): void {
    if (!dragRef.current) {
      return;
    }
    dragRef.current = null;
    endResizeGesture(document.body, resizeHandleRef.current);
    resizeHandleRef.current = null;
    setTreeWidth(latestWidthRef.current);
  }

  const toggleDir = useCallback(
    (entry: FileEntry) => {
      setExpanded((current) => {
        const next = new Set(current);
        if (next.has(entry.path)) {
          next.delete(entry.path);
          return next;
        }
        next.add(entry.path);
        if (!childrenByPath.has(entry.path) && cwd) {
          setLoading((l) => new Set(l).add(entry.path));
          void window.modus.files
            .list({ cwd, dir: entry.path })
            .then((entries: FileEntry[]) => {
              setChildrenByPath((map) => new Map(map).set(entry.path, entries));
            })
            .catch(() => {
              setChildrenByPath((map) => new Map(map).set(entry.path, []));
            })
            .finally(() => {
              setLoading((l) => {
                const n = new Set(l);
                n.delete(entry.path);
                return n;
              });
            });
        }
        return next;
      });
    },
    [childrenByPath, cwd],
  );

  /** Load a file from disk into the viewer (drops any draft: callers guard). */
  const loadFile = useCallback(
    (path: string) => {
      if (!cwd) {
        return;
      }
      setFileError(undefined);
      setLineTarget(undefined);
      setKeptDraftNotice(false);
      void window.modus.files
        .read({ cwd, path })
        .then((file: FileReadResult) => {
          setSelectedFile(file);
          setSavedContent(editableFileContent(file));
          setDraftContent(editableFileContent(file));
        })
        .catch((error: unknown) => {
          setSelectedFile(undefined);
          setSavedContent(undefined);
          setDraftContent(undefined);
          setFileError(errorText(error));
        });
    },
    [cwd],
  );

  /**
   * Run `proceed` now, or, when the open file is dirty and `targetPath` is a
   * different file, only after Save / Discard (Cancel drops it).
   */
  const guardSwitch = useCallback((targetPath: string, proceed: () => void) => {
    if (filesSwitchDecision(dirtyRef.current, selectedPathRef.current, targetPath) === "ask") {
      setSwitchError(undefined);
      setPendingSwitch({ proceed });
      return;
    }
    proceed();
  }, []);

  const openFile = useCallback(
    (entry: FileEntry) => {
      if (!cwd) {
        return;
      }
      // Re-clicking the open dirty file keeps the draft (it used to reload it).
      if (filesOpenDecision(dirtyRef.current, selectedPathRef.current, entry.path) === "keep") {
        return;
      }
      guardSwitch(entry.path, () => loadFile(entry.path));
    },
    [cwd, guardSwitch, loadFile],
  );

  /** Expand the tree down to `file` (reveal). False when cancelled midway. */
  const expandAncestors = useCallback(
    async (file: FileReadResult, isCancelled: () => boolean): Promise<boolean> => {
      if (!cwd) return false;
      for (const acc of revealAncestorDirs(file.relativePath)) {
        const entries = await window.modus.files.list({ cwd, dir: acc });
        if (isCancelled()) {
          return false;
        }
        const dirAbs = joinWorkspacePath(cwd, acc);
        setChildrenByPath((map) => new Map(map).set(dirAbs, entries));
        setExpanded((set) => new Set(set).add(dirAbs));
      }
      return true;
    },
    [cwd],
  );

  const showRevealed = useCallback(
    async (
      file: FileReadResult,
      line: { line: number; key: number } | undefined,
      isCancelled: () => boolean,
    ) => {
      if (!(await expandAncestors(file, isCancelled))) {
        return;
      }
      setSelectedFile(file);
      setSavedContent(editableFileContent(file));
      setDraftContent(editableFileContent(file));
      setFileError(undefined);
      setKeptDraftNotice(false);
      setLineTarget(line);
    },
    [expandAncestors],
  );

  // External reveal (search result row or chat file chip): expand ancestors +
  // open the file. C2.2: the open dirty file keeps its draft (jump + notice);
  // a different file while dirty asks Save / Discard / Cancel first. The reveal
  // is always consumed, so the next click on the same result fires again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: helpers are stable per cwd; consumed via ref.
  useEffect(() => {
    if (!cwd || !revealPath) {
      return;
    }
    let cancelled = false;
    const isCancelled = () => cancelled;
    void (async () => {
      try {
        const file = await window.modus.files.read({ cwd, path: revealPath });
        if (cancelled) {
          return;
        }
        const line = revealLineRef.current;
        const decision = filesRevealDecision(
          dirtyRef.current,
          selectedPathRef.current,
          file.path,
          line !== undefined,
        );
        if (decision.kind === "keepDraft") {
          // Same file with unsaved edits: keep the draft, just jump. The
          // notice only matters when there is a line to jump to (chip: none).
          if (!(await expandAncestors(file, isCancelled))) {
            return;
          }
          setFileError(undefined);
          setLineTarget(line);
          setKeptDraftNotice(decision.notice);
          return;
        }
        if (decision.kind === "ask") {
          // Different file while dirty: ask first. Proceeding re-reads, since
          // the dialog may have been open for a while.
          setSwitchError(undefined);
          setPendingSwitch({
            proceed: () => {
              void window.modus.files
                .read({ cwd, path: file.path })
                .then((fresh: FileReadResult) => showRevealed(fresh, line, () => false))
                .catch((error: unknown) => setFileError(errorText(error)));
            },
          });
          return;
        }
        // Clean (or nothing open): exactly as before.
        await showRevealed(file, line, isCancelled);
      } catch (error: unknown) {
        if (!cancelled) {
          setFileError(errorText(error));
        }
      } finally {
        if (!cancelled) {
          onRevealConsumedRef.current?.();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd, revealPath]);

  const saveFile = useCallback(async () => {
    if (!cwd || !selectedFile || draftContent === undefined) {
      return;
    }
    if (selectedFile.binary || selectedFile.truncated) {
      return;
    }
    const result = await window.modus.files.write({
      cwd,
      path: selectedFile.path,
      content: draftContent,
    });
    setSavedContent(draftContent);
    setKeptDraftNotice(false);
    setSelectedFile({
      ...selectedFile,
      content: draftContent,
      size: result.size,
      truncated: false,
      binary: false,
    });
  }, [cwd, draftContent, selectedFile]);

  const resolveSwitch = useCallback(
    async (choice: "save" | "discard" | "cancel") => {
      const pending = pendingSwitch;
      if (!pending) return;
      if (choice === "cancel") {
        setPendingSwitch(undefined);
        setSwitchError(undefined);
        return;
      }
      if (choice === "save") {
        setSwitchBusy(true);
        setSwitchError(undefined);
        try {
          await saveFile();
        } catch (error: unknown) {
          // Stay on the current file, draft intact, error shown; no switch.
          setSwitchError(errorText(error));
          return;
        } finally {
          setSwitchBusy(false);
        }
      } else {
        setDraftContent(savedContent);
      }
      setPendingSwitch(undefined);
      setSwitchError(undefined);
      pending.proceed();
    },
    [pendingSwitch, saveFile, savedContent],
  );

  // Flatten the expanded tree into the visible rows (DFS, dirs already sorted).
  const rows = useMemo<FlatNode[]>(
    () => flattenFileTree(rootEntries, expanded, childrenByPath),
    [rootEntries, expanded, childrenByPath],
  );

  const visibleRows = useMemo(() => filterFileRows(rows, query), [rows, query]);
  const listState = fileTreeListState(cwd, rows.length, visibleRows.length);

  const selectedPath = selectedFile?.path;
  const companion = useMemo(() => {
    if (!selectedPath || !workspaceId) return undefined;
    const base = selectedPath.replace(/\.(test|spec)(?=\.[^./\\]+$)/, "");
    const candidates =
      base === selectedPath
        ? [".test", ".spec"].map((suffix) => base.replace(/(\.[^./\\]+)$/, `${suffix}$1`))
        : [base];
    return rows.find(
      ({ entry }) =>
        entry.kind === "file" && entry.path !== selectedPath && candidates.includes(entry.path),
    )?.entry;
  }, [selectedPath, rows, workspaceId]);
  const viewerNote = selectedFile?.truncated ? t("files.previewTruncated") : undefined;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" ref={panelRef}>
      <div className="toolbar-row flex shrink-0 items-center gap-2 border-hairline border-b pr-1.5 pl-3">
        <FileBreadcrumb cwd={cwd} dirty={dirty} file={selectedFile} t={t} />
        {viewerNote ? <span className="shrink-0 text-2xs text-fg-muted">{viewerNote}</span> : null}
        <FileActions
          cwd={cwd}
          file={selectedFile}
          onToggleWordWrap={() => setWordWrap((value) => !value)}
          t={t}
          wordWrap={wordWrap}
        />
        <Tooltip content={treeOpen ? t("files.hideTree") : t("files.showTree")} side="bottom">
          <button
            aria-label={t("files.toggleTree")}
            aria-pressed={treeOpen}
            className={cn(
              "toolbar-icon-button flex shrink-0 items-center justify-center rounded-md transition-colors hover:bg-hover",
              treeOpen && "bg-active",
            )}
            data-active={treeOpen}
            onClick={() => setTreeOpen((open) => !open)}
            type="button"
          >
            <IconFolders size={18} stroke={1.7} />
          </button>
        </Tooltip>
      </div>

      <div className={cn("flex min-h-0 flex-1", compact && "flex-col")}>
        <m.div
          inert={!treeOpen}
          hidden={compact && !treeOpen}
          className={cn(
            "shrink-0 overflow-hidden border-hairline",
            compact ? "border-b" : "border-r",
          )}
          style={
            compact
              ? { width: "100%", height: selectedFile || fileError ? "30%" : "100%" }
              : { width: treeW }
          }
        >
          <m.div
            className="flex h-full min-h-0 flex-col"
            data-panel-content=""
            style={{ opacity: treeContentOpacity }}
          >
            <div className="shrink-0 px-2 pt-2 pb-1">
              <label className="relative block">
                <IconSearch
                  className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 toolbar-icon"
                  size={16}
                  stroke={1.7}
                />
                <input
                  className="h-8 w-full rounded-lg border border-hairline bg-surface pr-2.5 pl-8 text-fg text-sm outline-none transition-colors placeholder:text-fg-faint focus:border-hairline-strong focus:bg-elevated"
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("files.filterPlaceholder")}
                  spellCheck={false}
                  type="search"
                  value={query}
                />
              </label>
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 py-1">
              {listState === "empty" || listState === "noWorkspace" ? (
                <div className="px-3 py-2 text-fg-muted text-xs">
                  {cwd ? t("files.empty") : t("files.noWorkspace")}
                </div>
              ) : listState === "noMatches" ? (
                <div className="px-3 py-2 text-fg-muted text-xs">{t("files.noMatches")}</div>
              ) : (
                visibleRows.map(({ entry, depth }) => (
                  <FileRow
                    depth={depth}
                    entry={entry}
                    expanded={expanded.has(entry.path)}
                    key={entry.path}
                    loading={loading.has(entry.path)}
                    onActivate={() =>
                      entry.kind === "directory" ? toggleDir(entry) : openFile(entry)
                    }
                    selected={entry.path === selectedPath}
                  />
                ))
              )}
            </div>
          </m.div>
        </m.div>

        {treeOpen && !compact ? (
          <button
            aria-label={t("files.resizeTree")}
            className="-ml-px relative z-10 w-1 shrink-0 cursor-col-resize transition-colors hover:bg-chip-strong data-[resizing]:bg-fg-faint"
            onBlur={stopResize}
            onLostPointerCapture={stopResize}
            onPointerCancel={stopResize}
            onPointerDown={startResize}
            onPointerMove={resize}
            onPointerUp={stopResize}
            type="button"
          />
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {keptDraftNotice && dirty ? (
            <div
              className="flex shrink-0 items-center gap-1.5 border-hairline-soft border-b px-3 py-1 text-2xs text-fg-muted"
              data-kept-draft-notice=""
              role="status"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-fg-muted/70" />
              {t("files.keptDraftNotice")}
            </div>
          ) : null}
          {workspaceId && selectedFile && !fileError && companion ? (
            <div className="shrink-0 px-2 py-1.5">
              <ContextModules
                scope={workspaceId}
                surface="files"
                items={[
                  {
                    id: "location",
                    title: t("files.related"),
                    icon: <IconFileText size={16} />,
                    source: t("files.matchedName"),
                    body: (
                      <button
                        type="button"
                        className="block w-full truncate text-left font-mono hover:underline"
                        onClick={() => openFile(companion)}
                      >
                        {companion.name}
                      </button>
                    ),
                  },
                ]}
              />
            </div>
          ) : null}
          <FileViewer
            cwd={cwd}
            error={fileError}
            file={selectedFile}
            onChange={setDraftContent}
            onSave={() => void saveFile()}
            revealLine={lineTarget}
            t={t}
            wordWrap={wordWrap}
            {...(onAddToChat ? { onAddToChat } : {})}
          />
        </div>
      </div>
      <UnsavedChangesDialog
        busy={switchBusy}
        error={switchError}
        fileName={fileNameOf(selectedFile)}
        locale={t.locale}
        onCancel={() => void resolveSwitch("cancel")}
        onDiscard={() => void resolveSwitch("discard")}
        onSave={() => void resolveSwitch("save")}
        open={pendingSwitch !== undefined}
      />
    </div>
  );
}

function FileBreadcrumb({
  cwd,
  dirty,
  file,
  t,
}: {
  cwd: string | undefined;
  dirty: boolean;
  file: FileReadResult | undefined;
  t: FilesTextFn;
}) {
  const { root, title, parts } = fileBreadcrumbModel(
    cwd,
    file?.relativePath,
    t("files.workspaceFallback"),
  );
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-sm" title={title}>
      <span className="shrink-0 truncate text-fg-muted">{root}</span>
      {parts.map(({ label: part, key, last }) => {
        return (
          <span className="flex min-w-0 items-center gap-1.5" key={key}>
            <IconChevronRight className="toolbar-icon shrink-0" size={15} stroke={1.8} />
            <span
              className={cn("min-w-0 truncate", last ? "font-medium text-fg" : "text-fg-muted")}
            >
              {part}
            </span>
            {last && dirty ? (
              <span
                aria-label={t("files.unsavedChanges")}
                className="size-1.5 shrink-0 rounded-full bg-fg-muted/70"
                role="img"
              />
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

function FileActions({
  cwd,
  file,
  wordWrap,
  onToggleWordWrap,
  t,
}: {
  cwd: string | undefined;
  file: FileReadResult | undefined;
  wordWrap: boolean;
  onToggleWordWrap(): void;
  t: FilesTextFn;
}) {
  const disabled = !cwd || !file;
  const openFile = (): void => {
    if (!cwd || !file) return;
    void window.modus.file.open({ cwd, path: file.path });
  };
  const openFolder = (): void => {
    if (!cwd || !file) return;
    void window.modus.file.open({ cwd, path: parentFilesPath(file.path) });
  };
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <Menu.Root>
        <Menu.Trigger
          aria-label={t("files.options")}
          className="toolbar-icon-button flex items-center justify-center rounded-md transition-colors hover:bg-hover data-popup-open:bg-hover disabled:opacity-35"
          disabled={disabled}
        >
          <IconDots size={18} stroke={1.8} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" side="bottom" sideOffset={6}>
            <Menu.Popup className="origin-(--transform-origin) min-w-[190px] popup-chrome popup-motion p-1">
              <MenuAction
                icon={<IconCopy size={16} stroke={1.75} />}
                onClick={() => file && void navigator.clipboard.writeText(file.path)}
              >
                {t("files.copyPath")}
              </MenuAction>
              <MenuAction
                disabled={!file || file.binary}
                icon={<IconFileText size={16} stroke={1.75} />}
                onClick={() => file && void navigator.clipboard.writeText(file.content)}
              >
                {t("files.copyContents")}
              </MenuAction>
              <MenuAction
                closeOnClick={false}
                icon={wordWrap ? <IconCheck size={16} stroke={1.8} /> : <span className="size-4" />}
                onClick={onToggleWordWrap}
              >
                {t("files.wordWrap")}
              </MenuAction>
              <div className="my-1 h-px bg-hairline" />
              <MenuAction icon={<IconFolderOpen size={16} stroke={1.75} />} onClick={openFolder}>
                {t("files.openContainingFolderMenu")}
              </MenuAction>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <button
        className="flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-fg text-xs outline-none transition-colors hover:bg-hover disabled:opacity-35 focus-visible:ring-2 focus-visible:ring-focus-ring"
        disabled={disabled}
        onClick={openFile}
        type="button"
      >
        <IconExternalLink size={16} stroke={1.75} />
        {t("files.open")}
      </button>
      <Tooltip content={t("files.openContainingFolder")} side="bottom">
        <button
          aria-label={t("files.openContainingFolder")}
          className="toolbar-icon-button flex items-center justify-center rounded-md transition-colors hover:bg-hover disabled:opacity-35"
          disabled={disabled}
          onClick={openFolder}
          type="button"
        >
          <IconFolderOpen size={18} stroke={1.7} />
        </button>
      </Tooltip>
    </div>
  );
}

function MenuAction({
  children,
  closeOnClick,
  disabled,
  icon,
  onClick,
}: {
  children: ReactNode;
  closeOnClick?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  onClick(): void;
}) {
  return (
    <Menu.Item
      className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5 text-fg text-sm outline-none select-none data-disabled:opacity-35 data-highlighted:bg-hover"
      closeOnClick={closeOnClick}
      disabled={disabled}
      onClick={onClick}
    >
      {icon ? (
        <span className="flex size-4 items-center justify-center text-fg-muted">{icon}</span>
      ) : null}
      <span className="flex-1">{children}</span>
    </Menu.Item>
  );
}

function FileRow({
  entry,
  depth,
  expanded,
  loading,
  selected,
  onActivate,
}: {
  entry: FileEntry;
  depth: number;
  expanded: boolean;
  loading: boolean;
  selected: boolean;
  onActivate: () => void;
}) {
  const isDir = entry.kind === "directory";
  const DirIcon = expanded ? IconFolderOpen : IconFolder;
  const FileIcon = isMarkdownPath(entry.path) ? IconFileText : IconFile;
  const iconUrl = materialIconForEntry(entry, expanded);
  return (
    <button
      className={cn(
        // Cursor-like density: airy row (36px) + 12px muted label so text floats with breathing room.
        "flex h-9 w-full min-w-0 items-center gap-1.5 rounded-sm pr-2 text-left text-2xs font-normal leading-none transition-colors",
        selected ? "bg-selected text-fg" : "text-fg hover:bg-hover",
      )}
      onClick={onActivate}
      style={{ paddingLeft: `${fileRowPaddingLeft(depth)}px` }}
      title={entry.relativePath}
      type="button"
    >
      {isDir ? (
        loading ? (
          <IconLoader2
            className="shrink-0 animate-spin text-fg-faint motion-reduce:animate-pulse"
            size={12}
            stroke={1.5}
          />
        ) : (
          <IconChevronRight
            className="disclosure-chevron shrink-0 text-fg-faint duration-(--motion-duration-base)"
            data-open={expanded ? "" : undefined}
            size={12}
            stroke={1.5}
          />
        )
      ) : (
        <span className="w-3 shrink-0" />
      )}
      {iconUrl ? (
        <img alt="" className="size-3.5 shrink-0 opacity-85" draggable={false} src={iconUrl} />
      ) : isDir ? (
        <DirIcon className="shrink-0 text-fg-faint" size={14} stroke={1.4} />
      ) : (
        <FileIcon className="shrink-0 text-fg-faint" size={14} stroke={1.4} />
      )}
      <span className="min-w-0 flex-1 truncate tracking-normal">{entry.name}</span>
    </button>
  );
}

function FileViewer({
  cwd,
  file,
  error,
  wordWrap,
  onChange,
  onSave,
  onAddToChat,
  revealLine,
  t,
}: {
  cwd: string | undefined;
  revealLine?: { line: number; key: number } | undefined;
  t: FilesTextFn;
  file: FileReadResult | undefined;
  error: string | undefined;
  wordWrap: boolean;
  onChange(value: string): void;
  onSave(): void;
  onAddToChat?(item: ContextItem): void;
}) {
  const mode = fileViewerMode(cwd, file, error);
  if (mode.kind === "error") {
    return <Centered>{error}</Centered>;
  }
  if (!file || mode.kind === "empty") {
    return (
      <EmptyState
        description={t("files.selectFile")}
        hint={t("files.noFileOpen")}
        icon={<IconFolders size={22} stroke={1.4} />}
      />
    );
  }
  if (mode.kind === "preview" && cwd) {
    return <PreviewHost cwd={cwd} path={file.path} {...(onAddToChat ? { onAddToChat } : {})} />;
  }
  if (mode.kind === "binaryNoPreview" || mode.kind === "preview") {
    return <Centered>{t("files.binaryNoPreview")}</Centered>;
  }
  if (mode.kind === "markdown") {
    return (
      <MarkdownExcerptPreview
        content={file.content}
        path={file.path}
        {...(onAddToChat ? { onAddToChat } : {})}
      />
    );
  }
  const readOnly = mode.readOnly;
  return (
    <CodeViewer
      absolutePath={file.path}
      className="h-full"
      content={file.content}
      {...(onAddToChat
        ? {
            onAddToChat: ({ path, range }: { path: string; range: CodeSelectionRange }) =>
              onAddToChat({ type: "file", path, range }),
          }
        : {})}
      onChange={readOnly ? undefined : onChange}
      onSave={readOnly ? undefined : onSave}
      path={file.relativePath}
      readOnly={readOnly}
      revealLine={revealLine}
      wordWrap={wordWrap}
    />
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center text-fg-muted text-xs">
      {children}
    </div>
  );
}
