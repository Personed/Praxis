import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import {
  IconChevronDown,
  IconDeviceDesktop,
  IconDots,
  IconHammer,
  IconListCheck,
  IconLoader2,
  IconPlus,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  AgentMode,
  ContextItem,
  ContextUsageInfo,
  ModelInfo,
  PromptDelivery,
  PromptImageAttachment,
  SkillSelection,
} from "../../../../shared/contracts";
import { ComposerRunningSweep } from "../../components/ui/ComposerRunningSweep";
import { ImageThumb } from "../../components/ui/ImageViewer";
import { MenuRow } from "../../components/ui/MenuRow";
import PromptBar from "../../components/ui/react-bits/PromptBar";
import { cn } from "../../lib/cn";
import { ContextUsageRing, contextUsagePercent, formatUsagePercent } from "../../lib/contextUsage";
import { composerImageChipMotion } from "../../lib/motion";
import { useShellText } from "../../lib/shellText";
import { ICON, ICON_STROKE } from "../../lib/uiDensity";
import { formatUiNumber, useUiIntlLocale } from "../../lib/uiIntl";
import { useWidthTier } from "../../lib/useWidthTier";
import { DesktopAssistDialog } from "../desktop-assist/DesktopAssistDialog";
import { useDesktopText } from "../desktop-assist/text";
import { DictationButton } from "../dictation/DictationButton";
import { DictationDune } from "../dictation/DictationDune";
import { dictationInsertion } from "../dictation/dictationModel";
import { useDictation } from "../dictation/useDictation";
import { ContextMentionMenu } from "./ContextMentionMenu";
import { resolveComposerKeyboardAction } from "./composerKeyboardModel";
import {
  buildComposerSubmission,
  type ComposerDraft,
  type ComposerDraftUpdate,
  createEmptyComposerDraft,
  isContextSnapshot,
  isDraftSnapshot,
  messageFromParts,
  shouldResetSubmittedDraft,
} from "./composerSubmissionModel";
import { contextItemKey } from "./composerTokens";
import { COMPOSER_TOOLBAR_BREAKPOINTS, ComposerToolbarTierContext } from "./composerToolbarTier";
import { MentionEditor, type MentionEditorHandle, type MentionEditorPart } from "./MentionEditor";
import type { MentionRow } from "./mentionMenuModel";
import { type ComposerSelectors, usePromptBarModels } from "./SessionModelPicker";
import { SlashMenu } from "./SlashMenu";
import { type ComposerImageUpdate, useComposerImages } from "./useComposerImages";
import { useComposerMentions } from "./useComposerMentions";
import { type SlashActionItem, type SlashItem, useComposerSlash } from "./useComposerSlash";

const ATTACHMENT_SOURCES = [
  { key: "files", name: "Attach files", attach: true, icon: <IconPlus size={16} /> },
];

/** Shared with read-only user bubbles — single radius/chrome truth for the prompt shell. */
export const COMPOSER_RADIUS_CLASS = "rounded-composer";
export const COMPOSER_SHELL_CLASS = cn("composer-glass", COMPOSER_RADIUS_CLASS);

export type ComposerProps = {
  placeholder?: string;
  model: string;
  models: ModelInfo[];
  contextItems: ContextItem[];
  contextUsage?: ContextUsageInfo;
  workspaceId: string | undefined;
  cwd: string | undefined;
  canSubmit: boolean;
  isRunning?: boolean;
  footer?: ReactNode;
  /** Input content shares the single elevated shell owned by ComposerDock. */
  integrated?: boolean;
  trailingActions?: ReactNode;
  /**
   * Session controls rendered by the host (session state): the chat's model chip, the
   * effort chip when the model has thinking options (PR 2, current chat only), and the
   * branch picker.
   */
  branchControl?: ReactNode;
  selectors?: ComposerSelectors;
  onContextChange(items: ContextItem[]): void;
  onSubmit(
    message: string,
    context: ContextItem[],
    delivery?: PromptDelivery,
    attachments?: PromptImageAttachment[],
    skills?: SkillSelection[],
    mode?: AgentMode,
  ): void | Promise<void>;
  onCompact?(): Promise<void>;
  onAbort?(): void;
  /**
   * When set, this instance is an inline edit-resend surface (same chrome as
   * the dock). Esc / the X control cancel; dock-only mode/model chrome is omitted.
   */
  onCancel?(): void;
  /** Controlled composer mode (build/plan); falls back to internal state. */
  mode?: AgentMode;
  onModeChange?(mode: AgentMode): void;
  /** Optional per-session draft, owned by the caller when the composer can unmount. */
  draft?: ComposerDraft;
  onDraftChange?(update: ComposerDraftUpdate): void;
};

export type { ComposerDraft, ComposerDraftUpdate };
export { createEmptyComposerDraft, messageFromParts };

export function cycleComposerMode(mode: AgentMode): AgentMode {
  if (mode === "build") return "plan";
  return "build";
}

function resolveUpdate<T>(update: T | ((current: T) => T), current: T): T {
  return typeof update === "function" ? (update as (value: T) => T)(current) : update;
}

export function Composer({
  placeholder,
  model,
  models,
  contextItems,
  contextUsage,
  workspaceId,
  cwd,
  canSubmit,
  footer,
  integrated = false,
  trailingActions,
  isRunning = false,
  onAbort,
  branchControl,
  selectors,
  onContextChange,
  onCompact,
  onSubmit,
  onCancel,
  mode: controlledMode,
  onModeChange,
  draft,
  onDraftChange,
}: ComposerProps) {
  const t = useShellText();
  const isInlineEdit = Boolean(onCancel);
  const promptBarModels = usePromptBarModels(models);
  const [uncontrolledDraft, setUncontrolledDraft] =
    useState<ComposerDraft>(createEmptyComposerDraft);
  const activeDraft = draft ?? uncontrolledDraft;
  const activeDraftRef = useRef(activeDraft);
  activeDraftRef.current = activeDraft;
  const contextItemsRef = useRef(contextItems);
  contextItemsRef.current = contextItems;
  const [dragging, setDragging] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | undefined>();
  const [internalMode, setInternalMode] = useState<AgentMode>("build");
  const mode = controlledMode ?? internalMode;
  const setDraft = useCallback(
    (update: ComposerDraftUpdate): void => {
      if (onDraftChange) {
        onDraftChange(update);
      } else {
        setUncontrolledDraft(update);
      }
    },
    [onDraftChange],
  );
  const setSelectedSkills = useCallback(
    (update: SkillSelection[] | ((current: SkillSelection[]) => SkillSelection[])): void => {
      setDraft((current) => ({
        ...current,
        selectedSkills: resolveUpdate(update, current.selectedSkills),
      }));
    },
    [setDraft],
  );
  const setImages = useCallback(
    (update: ComposerImageUpdate): void => {
      setDraft((current) => ({ ...current, images: resolveUpdate(update, current.images) }));
    },
    [setDraft],
  );
  const setMode = (next: AgentMode): void => {
    onModeChange?.(next);
    if (controlledMode === undefined) {
      setInternalMode(next);
    }
  };
  const editorRef = useRef<MentionEditorHandle>(null);
  const editorWrapRef = useRef<HTMLDivElement>(null);
  const submissionInFlightRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [toolbarRef, toolbarTier] = useWidthTier<HTMLDivElement>(COMPOSER_TOOLBAR_BREAKPOINTS);
  // sm: secondary actions (Attach) collapse into one overflow menu.
  const toolbarOverflow = toolbarTier === "sm" && !isInlineEdit;
  const { addFiles, images, removeImage, toAttachments, updateImage } = useComposerImages({
    images: activeDraft.images,
    onImagesChange: setImages,
  });
  const value = activeDraft.value;
  const selectedSkills = activeDraft.selectedSkills;
  const [textBeforeCaret, setTextBeforeCaret] = useState(value);
  const dictation = useDictation({
    onCommit: (text) => {
      const insertion = dictationInsertion(textBeforeCaret, text);
      if (insertion) editorRef.current?.insertText(insertion);
    },
  });
  const dictationOpen =
    dictation.phase === "listening" ||
    dictation.phase === "finishing" ||
    dictation.phase === "requesting" ||
    dictation.phase === "error";
  const hasText = value.trim().length > 0;
  const hasImages = images.length > 0;
  const reducedMotion = useReducedMotion() ?? false;
  const imageChipMotion = composerImageChipMotion(reducedMotion);
  const hasSelectedSkills = selectedSkills.length > 0;
  const hasInlineTokens = contextItems.length > 0 || hasSelectedSkills;
  const hasContent = hasText || hasImages || contextItems.length > 0 || hasSelectedSkills;
  const currentModel = models.find((item) => item.id === model);
  const {
    activeIndex,
    isOpen,
    mention,
    rows: mentionRows,
    setActiveIndex,
    moveActive,
    openCategory,
    backToRoot,
    atCategoryRoot,
    expandMore,
  } = useComposerMentions({
    cwd,
    value: textBeforeCaret,
    workspaceId,
  });
  const [desktopOpen, setDesktopOpen] = useState(false);
  const desktopText = useDesktopText();
  const desktopAvailable =
    !isInlineEdit &&
    typeof window !== "undefined" &&
    Boolean(window.modus?.desktopAssist) &&
    ["linux", "darwin", "win32"].includes(window.modus?.app?.platform ?? "");
  const showDesktop = () => {
    if (dictationOpen) dictation.cancel();
    setDesktopOpen(true);
  };
  const desktopIcon = <IconDeviceDesktop size={16} stroke={ICON_STROKE.sm} />;
  const usagePercent = contextUsagePercent(contextUsage);
  const usageLabel =
    usagePercent === undefined ? "" : ` (${formatUsagePercent(usagePercent)} full)`;
  const slashActions: SlashActionItem[] = onCompact
    ? [
        {
          kind: "action",
          key: "action:compact",
          name: "Compact",
          description: `Compact this chat's context${usageLabel}`,
          disabled: isRunning,
          leading: <ContextUsageRing percent={usagePercent} />,
          run: onCompact,
        },
      ]
    : [];
  if (desktopAvailable) {
    slashActions.push({
      kind: "action",
      key: "action:desktop",
      name: "desktop",
      description: desktopText.title,
      leading: desktopIcon,
      run: async () => showDesktop(),
    });
  }
  const slash = useComposerSlash({ actions: slashActions, cwd, value: textBeforeCaret });

  // Portalled popup menus no longer live inside the editor's DOM subtree, so a
  // pointer down elsewhere in the app must explicitly dismiss the trigger text.
  // A click inside an iframe (DOOM home) never reaches this document: dismiss when
  // the iframe takes focus instead, without pulling focus back out of it.
  const slashTrigger = slash.isOpen ? `/${slash.query ?? ""}` : undefined;
  const mentionTrigger = isOpen && mention ? `@${mention.query}` : undefined;
  const trigger = slashTrigger ?? mentionTrigger;
  useEffect(() => {
    if (!trigger) return;
    let dismissed = false;
    let iframeCheck: number | undefined;
    const dismissTrigger = (focus: boolean) => {
      if (dismissed) return;
      dismissed = editorRef.current?.dismissTrigger(trigger, { focus }) ?? false;
    };
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (editorWrapRef.current?.contains(target) || target.closest("[data-composer-popup]")) {
        return;
      }
      dismissTrigger(true);
    };
    const iframeFocused = () => document.activeElement instanceof HTMLIFrameElement;
    const dismissToIframe = () => {
      if (iframeFocused()) {
        dismissTrigger(false);
        return;
      }
      // `activeElement` can still be <body> while the window blur dispatches;
      // re-check once focus has settled on the frame.
      window.clearTimeout(iframeCheck);
      iframeCheck = window.setTimeout(() => {
        if (iframeFocused()) dismissTrigger(false);
      }, 0);
    };
    const dismissOnIframeFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLIFrameElement) dismissTrigger(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismissOnIframeFocus, true);
    window.addEventListener("blur", dismissToIframe);
    return () => {
      window.clearTimeout(iframeCheck);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismissOnIframeFocus, true);
      window.removeEventListener("blur", dismissToIframe);
    };
  }, [trigger]);

  async function send(
    delivery: PromptDelivery = isRunning ? "follow-up" : "normal",
  ): Promise<void> {
    const payload = buildComposerSubmission({
      draft: activeDraft,
      contextItems,
      attachments: toAttachments(),
      delivery,
      mode,
      canSubmit,
      submissionInFlight: submissionInFlightRef.current,
      modelSelected: Boolean(model),
    });
    if (!payload) {
      return;
    }
    submissionInFlightRef.current = true;

    const submittedDraft = activeDraft;
    const submittedContext = contextItems;
    setSubmitError(undefined);
    setSubmitting(true);
    try {
      await onSubmit(
        payload.message,
        payload.contextItems,
        payload.delivery,
        payload.attachments,
        payload.skills,
        payload.mode,
      );

      // Inline edit owns its history reload and is removed by the host on success.
      // A new prompt clears only the exact snapshot accepted by its destination.
      if (!isInlineEdit) {
        const submittedDraftIsCurrent = isDraftSnapshot(activeDraftRef.current, submittedDraft);
        const resetSubmittedDraft = shouldResetSubmittedDraft({
          current: activeDraftRef.current,
          submitted: submittedDraft,
          submittedDraftIsCurrent,
        });
        setDraft((current) => (resetSubmittedDraft ? createEmptyComposerDraft() : current));
        if (resetSubmittedDraft) {
          // The contenteditable can retain its DOM when the accepted draft returns
          // to the legacy empty shape (`parts` omitted); clear the live editor too.
          editorRef.current?.clear();
        }
        if (
          submittedDraftIsCurrent &&
          isContextSnapshot(contextItemsRef.current, submittedContext)
        ) {
          onContextChange([]);
        }
      }
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submissionInFlightRef.current = false;
      setSubmitting(false);
    }
  }

  function selectSlashItem(item: SlashItem): void {
    if (item.kind === "action") {
      if (item.disabled) return;
      editorRef.current?.deleteBeforeCaret((slash.query?.length ?? 0) + 1);
      setSubmitError(undefined);
      void item
        .run()
        .catch((cause: unknown) =>
          setSubmitError(cause instanceof Error ? cause.message : String(cause)),
        );
      return;
    }
    if (item.kind === "skill") {
      if (selectedSkills.some((skill) => skill.path === item.skill.path)) {
        editorRef.current?.deleteBeforeCaret((slash.query?.length ?? 0) + 1);
        return;
      }
      editorRef.current?.insertSkillToken(
        { name: item.skill.name, path: item.skill.path },
        (slash.query?.length ?? 0) + 1,
      );
      return;
    }
    // Commands seed the composer with their instruction prefix to keep typing.
    editorRef.current?.insertText(item.command.prefix, (slash.query?.length ?? 0) + 1);
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>): void {
    const files = [...event.clipboardData.items]
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (files.length > 0) {
      event.preventDefault();
      void addFiles(files);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    setDragging(false);
    if (event.dataTransfer.files.length > 0) {
      event.preventDefault();
      void addFiles(event.dataTransfer.files);
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    if ([...event.dataTransfer.items].some((item) => item.kind === "file")) {
      event.preventDefault();
      setDragging(true);
    }
  }

  function addContextItem(item: ContextItem): void {
    const key = contextItemKey(item);
    if (!contextItems.some((existing) => contextItemKey(existing) === key)) {
      editorRef.current?.insertContextToken(item, mention ? mention.query.length + 1 : 0);
      return;
    }
    if (mention) {
      editorRef.current?.deleteBeforeCaret(mention.query.length + 1);
    }
  }

  /** Route an @-menu row: drill into a category, add an item, or expand "more". */
  function selectMentionRow(row: MentionRow): void {
    if (row.row === "nav") {
      if (mention) {
        editorRef.current?.deleteBeforeCaret(mention.query.length);
      }
      openCategory(row.target);
    } else if (row.row === "add") {
      addContextItem(row.item);
    } else if (row.row === "more") {
      expandMore();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const mentionRow = mentionRows[activeIndex];
    const action = resolveComposerKeyboardAction({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      composing: isComposing || event.nativeEvent.isComposing,
      slashOpen: slash.isOpen,
      slashSelectionAvailable: slash.items[slash.activeIndex] !== undefined,
      mentionOpen: isOpen,
      mentionSelectionAvailable: mentionRow !== undefined && mentionRow.row !== "header",
      atMentionCategoryRoot: atCategoryRoot,
      valueEmpty: !value,
      hasSelectedSkills: selectedSkills.length > 0,
      hasContextItems: contextItems.length > 0,
      canCancel: onCancel !== undefined,
      canAbort: onAbort !== undefined,
      isRunning,
      submitting,
    });
    if (action.type === "none") return;
    event.preventDefault();

    switch (action.type) {
      case "cycle-mode":
        setMode(cycleComposerMode(mode));
        return;
      case "slash-move": {
        const count = slash.items.length;
        slash.setActiveIndex((index) => (index + action.delta + count) % count);
        return;
      }
      case "remove-last-skill":
        setSelectedSkills((current) => current.slice(0, -1));
        return;
      case "remove-last-context": {
        const lastContextItem = contextItems.at(-1);
        if (lastContextItem) {
          const key = contextItemKey(lastContextItem);
          onContextChange(contextItems.filter((item) => contextItemKey(item) !== key));
        }
        return;
      }
      case "slash-dismiss":
        editorRef.current?.deleteBeforeCaret((slash.query?.length ?? 0) + 1);
        return;
      case "slash-select": {
        const item = slash.items[slash.activeIndex];
        if (item) selectSlashItem(item);
        return;
      }
      case "mention-move":
        moveActive(action.delta);
        return;
      case "mention-back-to-root":
        backToRoot();
        return;
      case "mention-dismiss":
        editorRef.current?.deleteBeforeCaret(mention ? mention.query.length + 1 : 0);
        return;
      case "mention-select":
        if (mentionRow && mentionRow.row !== "header") selectMentionRow(mentionRow);
        return;
      case "cancel":
        onCancel?.();
        return;
      case "abort":
        onAbort?.();
        return;
      case "send":
        send(action.steer ? "steer" : undefined);
        return;
    }
  }

  function handleEditorChange(
    text: string,
    items: ContextItem[],
    skills: SkillSelection[],
    nextTextBeforeCaret: string,
    parts: MentionEditorPart[],
  ): void {
    setDraft((current) => ({ ...current, value: text, selectedSkills: skills, parts }));
    onContextChange(items);
    setTextBeforeCaret(nextTextBeforeCaret);
  }

  return (
    <div className="relative flex flex-col items-stretch">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-drop is a pointer-only enhancement; keyboard users attach images via paste in the editor. */}
      <div
        className={cn(
          "composer-prompt-shell relative transition-[border-color] duration-(--motion-duration-base)",
          integrated ? "border-0 bg-transparent shadow-none" : "composer-glass",
          !integrated && COMPOSER_RADIUS_CLASS,
          !integrated && Boolean(footer) && "z-10",
          // No focus glow: only text focus or drag nudges the border one notch brighter.
          dragging && "composer-glass-active",
          submitting && "pointer-events-none opacity-60",
        )}
        {...(!integrated ? { "data-composer-surface": "" } : {})}
        onDragLeave={() => setDragging(false)}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <AnimatePresence>
          {isRunning ? <ComposerRunningSweep key="composer-running" /> : null}
        </AnimatePresence>
        <ComposerToolbarTierContext.Provider value={toolbarTier}>
          <PromptBar
            accessory={
              dictationOpen || images.length > 0 ? (
                <>
                  {dictationOpen ? (
                    <DictationDune
                      error={dictation.error}
                      levelRef={dictation.levelRef}
                      onCancel={dictation.cancel}
                      onStop={dictation.stop}
                      phase={dictation.phase}
                      seconds={dictation.seconds}
                      words={dictation.words}
                    />
                  ) : null}
                  {images.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      <AnimatePresence initial={false}>
                        {images.map((image) => (
                          <m.div
                            animate={imageChipMotion.animate}
                            className="composer-image-chip group/image relative rounded-xl has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring/60"
                            data-composer-image=""
                            exit={imageChipMotion.exit}
                            initial={imageChipMotion.initial}
                            key={image.id}
                            layout
                            transition={imageChipMotion.transition}
                          >
                            <ImageThumb
                              alt={image.name}
                              className="composer-image-thumb size-14 rounded-xl object-contain outline-none"
                              onSaveEdited={(dataUrl) => updateImage(image.id, dataUrl)}
                              src={image.dataUrl}
                              title={image.name}
                            />
                            <button
                              aria-label={`Remove ${image.name}`}
                              className="composer-image-remove absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full text-fg-muted opacity-0 outline-none transition-[opacity,color,background-color] duration-(--motion-duration-fast) hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring/60 group-focus-within/image:opacity-100 group-hover/image:opacity-100"
                              onClick={() => removeImage(image.id)}
                              type="button"
                            >
                              <IconX size={ICON.xs} stroke={ICON_STROKE.xs} />
                            </button>
                          </m.div>
                        ))}
                      </AnimatePresence>
                    </div>
                  ) : null}
                </>
              ) : null
            }
            background="var(--modus-prompt-field)"
            busy={isRunning}
            canSend={hasContent && canSubmit && Boolean(model)}
            className="modus-prompt-bar"
            color="var(--modus-prompt-ink)"
            commands={[]}
            editor={
              <div
                className="relative z-10"
                ref={editorWrapRef}
                onCompositionEnd={() => setIsComposing(false)}
                onCompositionStart={() => setIsComposing(true)}
              >
                {!hasText && !hasInlineTokens && !isComposing ? (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 top-0 text-md font-light text-fg-placeholder leading-normal"
                  >
                    {placeholder ?? t("shell.composerPlaceholder")}
                  </div>
                ) : null}
                <MentionEditor
                  className="min-h-[1lh] text-md font-normal text-fg leading-normal"
                  contextItems={contextItems}
                  onChange={handleEditorChange}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  parts={activeDraft.parts}
                  ref={editorRef}
                  skills={selectedSkills}
                  value={value}
                />
                <ContextMentionMenu
                  activeIndex={activeIndex}
                  anchor={editorWrapRef.current}
                  onHover={setActiveIndex}
                  onSelect={selectMentionRow}
                  rows={isOpen ? mentionRows : []}
                />
                {slash.isOpen ? (
                  <SlashMenu
                    activeIndex={slash.activeIndex}
                    anchor={editorWrapRef.current}
                    items={slash.items}
                    onSelect={selectSlashItem}
                  />
                ) : null}
              </div>
            }
            efforts={selectors?.efforts.map((option) => option.value) ?? []}
            effortLabel={(value) => {
              const label =
                selectors?.efforts.find((option) => option.value === value)?.label ?? value;
              if (label !== value) return label;
              switch (value) {
                case "low":
                  return t("shell.effortLow");
                case "medium":
                  return t("shell.effortMedium");
                case "high":
                  return t("shell.effortHigh");
                default:
                  return label;
              }
            }}
            focusEditor={() => editorRef.current?.focus()}
            models={selectors ? promptBarModels : []}
            selectedModel={model}
            selectedEffort={selectors?.effort ?? ""}
            {...(selectors?.modelLabel ? { modelLabel: selectors.modelLabel } : {})}
            {...(selectors?.disabledReason
              ? { selectorsDisabledReason: selectors.disabledReason }
              : {})}
            {...(selectors
              ? {
                  onEffortChange: selectors.onEffortChange,
                  onModelChange: selectors.onModelChange,
                  selectorsDisabled: selectors.disabled ?? false,
                }
              : {})}
            onSend={() => void send()}
            {...(onAbort ? { onStop: onAbort } : {})}
            sendDisabled={isRunning ? !onAbort : submitting}
            sendIndicator={
              submitting && !isRunning ? (
                <IconLoader2
                  className="animate-spin motion-reduce:animate-pulse"
                  size={ICON.sm}
                  stroke={ICON_STROKE.sm}
                />
              ) : null
            }
            sources={
              toolbarOverflow
                ? []
                : desktopAvailable
                  ? [
                      ...ATTACHMENT_SOURCES,
                      {
                        key: "desktop",
                        name: desktopText.title,
                        icon: desktopIcon,
                        action: showDesktop,
                      },
                    ]
                  : ATTACHMENT_SOURCES
            }
            onAttach={() => {
              fileInputRef.current?.click();
              return undefined;
            }}
            attachControl={
              toolbarOverflow ? (
                <Menu.Root>
                  <Menu.Trigger
                    aria-label="More actions"
                    className="app-no-drag flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ring/50 data-popup-open:bg-hover"
                    data-testid="composer-overflow-trigger"
                    title="More actions"
                  >
                    <IconDots size={ICON.md} stroke={ICON_STROKE.md} />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Positioner align="start" side="top" sideOffset={6}>
                      <Menu.Popup
                        className="origin-(--transform-origin) min-w-[184px] popup-chrome popup-motion p-1"
                        data-testid="composer-overflow-menu"
                      >
                        <MenuRow
                          icon={<IconPlus size={ICON.sm} stroke={ICON_STROKE.sm} />}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          Attach files
                        </MenuRow>
                        {desktopAvailable ? (
                          <MenuRow icon={desktopIcon} onClick={showDesktop}>
                            {desktopText.title}
                          </MenuRow>
                        ) : null}
                      </Menu.Popup>
                    </Menu.Positioner>
                  </Menu.Portal>
                </Menu.Root>
              ) : undefined
            }
            toolbar={
              <>
                <input
                  accept="image/*"
                  className="hidden"
                  multiple
                  onChange={(event) => {
                    // Copy first: clearing `value` below empties the live FileList
                    // before the async reader gets past the first file.
                    const files = Array.from(event.target.files ?? []);
                    if (files.length > 0) {
                      void addFiles(files);
                    }
                    event.target.value = "";
                  }}
                  ref={fileInputRef}
                  type="file"
                />

                {!isInlineEdit ? (
                  <>
                    <ModePill
                      mode={mode}
                      onCycle={() => setMode(cycleComposerMode(mode))}
                      onExit={() => setMode("build")}
                    />
                    {branchControl}
                  </>
                ) : null}
              </>
            }
            toolbarTrailing={
              <>
                {submitError ? (
                  <span className="min-w-0 truncate text-2xs text-danger" title={submitError}>
                    {submitError}
                  </span>
                ) : null}

                {!isInlineEdit ? (
                  <ContextUsageIndicator
                    {...(currentModel?.contextWindow
                      ? { contextWindow: currentModel.contextWindow }
                      : {})}
                    {...(contextUsage ? { usage: contextUsage } : {})}
                  />
                ) : null}

                {trailingActions}

                <DictationButton controller={dictation} />

                {onCancel ? (
                  <button
                    aria-label="Cancel"
                    className="flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
                    disabled={submitting}
                    onClick={onCancel}
                    type="button"
                  >
                    <IconX size={ICON.md} stroke={ICON_STROKE.md} />
                  </button>
                ) : null}
              </>
            }
            toolbarProps={{
              "data-testid": "composer-toolbar",
              "data-width-tier": toolbarTier,
              ref: toolbarRef,
            }}
          />
        </ComposerToolbarTierContext.Provider>
        {footer ? (
          <div className="relative z-10 px-3 py-1.5" data-testid="composer-footer">
            {footer}
          </div>
        ) : null}
      </div>
      {desktopOpen && desktopAvailable ? (
        <DesktopAssistDialog model={currentModel} onClose={() => setDesktopOpen(false)} />
      ) : null}
    </div>
  );
}

function ModePill({
  mode,
  onCycle,
  onExit,
}: {
  mode: AgentMode;
  onCycle: () => void;
  onExit: () => void;
}) {
  const t = useShellText();
  const label = t(mode === "plan" ? "shell.mode.plan" : "shell.mode.build");
  const activePlanningMode = mode !== "build";
  return (
    <div className="app-no-drag inline-flex h-7 shrink-0 items-center gap-0.5">
      <button
        aria-label={t("shell.mode.change", { mode: label })}
        className={cn(
          "composer-mode-pill inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 transition-colors",
          activePlanningMode
            ? "bg-accent/15 text-accent hover:bg-accent/20"
            : "bg-chip text-fg-muted hover:bg-hover hover:text-fg",
        )}
        data-mode={mode}
        onClick={onCycle}
        title={t("shell.mode.hint", { mode: label })}
        type="button"
      >
        {activePlanningMode ? (
          <IconListCheck aria-hidden size={ICON.sm} stroke={ICON_STROKE.sm} />
        ) : (
          <IconHammer aria-hidden size={ICON.sm} stroke={ICON_STROKE.sm} />
        )}
        <span className="font-medium text-xs">{label}</span>
        <IconChevronDown
          aria-hidden
          className="opacity-70"
          size={ICON.xs}
          stroke={ICON_STROKE.xs}
        />
      </button>
      {activePlanningMode ? (
        <button
          aria-label={t("shell.mode.exit", { mode: label })}
          className="flex size-6 items-center justify-center rounded-md text-accent/70 transition-colors hover:bg-accent/15 hover:text-accent"
          onClick={onExit}
          type="button"
        >
          <IconX aria-hidden size={ICON.xs} stroke={ICON_STROKE.xs} />
        </button>
      ) : null}
    </div>
  );
}

function ContextUsageIndicator({
  contextWindow,
  usage,
}: {
  contextWindow?: number;
  usage?: ContextUsageInfo;
}) {
  const percent = contextUsagePercent(usage);
  const label = percent === undefined ? "not available yet" : `${Math.round(percent)}%`;

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Context usage ${label}`}
        className="app-no-drag flex h-[26px] w-[26px] items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg data-popup-open:bg-hover data-popup-open:text-fg"
      >
        <ContextUsageRing percent={percent} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" side="top" sideOffset={8}>
          <Popover.Popup className="origin-(--transform-origin) popup-chrome p-2 transition-[transform,opacity] duration-(--motion-duration-fast) data-ending-style:opacity-0 data-starting-style:opacity-0">
            <ContextUsageTooltip
              {...(contextWindow ? { contextWindow } : {})}
              {...(usage ? { usage } : {})}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ContextUsageTooltip({
  contextWindow,
  usage,
}: {
  contextWindow?: number;
  usage?: ContextUsageInfo;
}) {
  const locale = useUiIntlLocale();
  const total = contextUsagePercent(usage);
  const usageWindow = usage?.contextWindow ?? contextWindow;
  const tokenLine =
    usage?.tokens !== null && usage?.tokens !== undefined && usageWindow
      ? `${formatUiNumber(usage.tokens, undefined, locale)} / ${formatUiNumber(usageWindow, undefined, locale)} tokens`
      : undefined;

  if (total === undefined && !tokenLine) {
    return (
      <div className="w-[260px] px-1 py-1.5 text-sm text-fg">
        <div className="mb-1 font-medium text-fg-muted">Context usage</div>
        <div className="text-fg-muted text-xs">No context usage yet.</div>
        {usageWindow ? (
          <div className="mt-2 text-2xs text-fg-muted">
            Context window {formatUiNumber(usageWindow, undefined, locale)} tokens
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="w-[320px] px-1 py-1.5 text-sm text-fg">
      <div className="mb-2 font-medium text-fg-muted">Context usage</div>
      <ContextUsageRow label="Total" strong value={formatUsagePercent(total)} />
      {tokenLine ? <div className="mt-2 text-xs text-fg-muted">{tokenLine}</div> : null}
    </div>
  );
}

function ContextUsageRow({
  label,
  strong = false,
  value,
}: {
  label: string;
  strong?: boolean;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-1">
      <span className={strong ? "font-semibold text-fg" : "text-fg-muted"}>{label}</span>
      <span className={strong ? "font-semibold text-fg" : "text-fg"}>{value}</span>
    </div>
  );
}
