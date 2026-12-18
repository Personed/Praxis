import { Dialog } from "@base-ui/react/dialog";
import {
  IconArrowRight,
  IconDeviceDesktop,
  IconLoader2,
  IconRefresh,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelInfo } from "../../../../shared/contracts";
import type { DesktopAssistReply, DesktopAssistRequest } from "../../../../shared/desktop-assist";
import { useShellText } from "../../lib/shellText";
import { usePortuguese } from "../../lib/uiLocale";
import { DictationButton } from "../dictation/DictationButton";
import { isDictationLive } from "../dictation/dictationSessionModel";
import { useDictation } from "../dictation/useDictation";
import { matchTargets } from "./targets";
import { useDesktopText } from "./text";

type Snapshot = Extract<DesktopAssistReply, { items: string[] }>;
type Status = Exclude<
  DesktopAssistReply["kind"],
  "suggestion" | "model-error" | "windows" | "controls"
>;
type Operation = DesktopAssistRequest["kind"];
const button =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-xs text-fg-muted hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50";

export function DesktopAssistDialog({
  model,
  onClose,
}: {
  model: ModelInfo | undefined;
  onClose(): void;
}) {
  const t = useDesktopText();
  const shell = useShellText();
  const language = usePortuguese() ? "pt-BR" : "en";
  const id = useRef("");
  const [busy, setBusy] = useState<Operation>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [status, setStatus] = useState<Status>();
  const [windowName, setWindowName] = useState("");
  const [query, setQuery] = useState("");
  const [shareModel, setShareModel] = useState<string>();
  const sharing = Boolean(
    shareModel && shareModel === model?.id && model.available && model.enabled,
  );
  const [suggestion, setSuggestion] = useState<number>();
  const search = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const changeQuery = useCallback((value: string) => {
    setQuery(value.slice(0, 500));
    setSuggestion(undefined);
    setShareModel(undefined);
  }, []);
  const dictation = useDictation({
    onCommit: changeQuery,
    lang: language === "pt-BR" ? language : "en-US",
  });
  const recording = isDictationLive(dictation.phase);
  const inspecting = snapshot?.kind === "controls";
  const results = matchTargets(
    snapshot?.items ?? [],
    sharing || suggestion !== undefined ? "" : query,
  );
  const rows =
    suggestion && suggestion > 0 ? results.filter((r) => r.index === suggestion) : results;
  const platform = window.modus.app.platform;
  const hint = platform === "win32" ? t.win32 : platform === "darwin" ? t.darwin : t.linux;
  const canAsk =
    inspecting && model?.available && model.enabled && query.trim().length > 0 && !recording;
  const interactive = !busy && !recording && !sharing;

  const request = useCallback(
    async (action: DesktopAssistRequest) => {
      if (inFlight.current || id.current !== action.session) return;
      inFlight.current = true;
      setBusy(action.kind);
      try {
        const reply = await window.modus.desktopAssist(action);
        if (id.current !== action.session) return;
        if ("items" in reply) {
          setSnapshot(reply);
          changeQuery("");
        } else if (reply.kind === "suggestion" || reply.kind === "model-error") {
          setSuggestion(reply.kind === "suggestion" ? reply.index : -1);
          setShareModel(undefined);
        } else {
          setStatus(reply.kind);
          setSnapshot(undefined);
        }
      } catch {
        if (id.current === action.session) {
          setStatus(action.kind === "activate" ? "uncertain" : "unavailable");
          setSnapshot(undefined);
        }
      } finally {
        if (id.current === action.session) {
          inFlight.current = false;
          setBusy(undefined);
        }
      }
    },
    [changeQuery],
  );

  useEffect(() => {
    if (snapshot && !busy) search.current?.focus();
  }, [busy, snapshot]);

  const scan = useCallback(() => {
    const session = crypto.randomUUID();
    id.current = session;
    inFlight.current = false;
    setStatus(undefined);
    setSnapshot(undefined);
    setWindowName("");
    changeQuery("");
    void request({ kind: "open", session, language });
  }, [changeQuery, language, request]);
  useEffect(() => {
    scan();
    return () => {
      const session = id.current;
      id.current = "";
      void window.modus.desktopAssist({ kind: "close", session }).catch(() => {});
    };
  }, [scan]);

  function select(label: string, index: number) {
    if (!interactive) return;
    if (!inspecting) setWindowName(label);
    void request({ kind: inspecting ? "activate" : "inspect", session: id.current, index });
  }
  function back() {
    dictation.cancel();
    scan();
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="desktop-assist-scrim fixed inset-0 z-50 bg-black/45" />
        <Dialog.Popup
          className="desktop-assist-dialog -translate-x-1/2 -translate-y-1/2 fixed top-1/2 left-1/2 z-50 flex max-h-[min(94vh,640px)] w-[min(520px,calc(100vw-2rem))] flex-col overflow-y-auto popup-chrome text-sm text-fg outline-none"
          initialFocus={search}
        >
          <div className="flex items-center justify-between gap-2 px-4 pt-3">
            <Dialog.Title className="flex items-center gap-2 font-medium text-sm">
              <IconDeviceDesktop size={17} />
              {t.title}
            </Dialog.Title>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={button}
                onClick={back}
                title={inspecting ? t.other : t.reload}
                disabled={busy === "activate"}
              >
                <IconRefresh size={14} />
                <span className="max-[460px]:sr-only">{inspecting ? t.other : t.reload}</span>
              </button>
              <Dialog.Close className={button} aria-label={t.close}>
                <IconX size={16} />
              </Dialog.Close>
            </div>
          </div>
          <Dialog.Description
            className="mx-4 mt-1 mb-3 truncate text-xs text-fg-muted"
            title={windowName || undefined}
          >
            {windowName || t.windows}
          </Dialog.Description>
          {busy ? (
            <div role="status" className="flex items-center justify-center gap-2 p-8 text-fg-muted">
              <IconLoader2 size={16} className="animate-spin motion-reduce:animate-pulse" />
              {busy === "open"
                ? t.scanning
                : busy === "inspect"
                  ? t.reading
                  : busy === "suggest"
                    ? t.finding
                    : t.pending}
            </div>
          ) : status ? (
            <div role="status" className="px-4 pt-2 pb-5">
              {t[status]} {status === "unavailable" ? hint : null}
            </div>
          ) : snapshot ? (
            snapshot.items.length ? (
              <>
                <div className="desktop-assist-query mx-3 flex shrink-0 items-center gap-2 rounded-xl border border-border bg-hover/40 px-2.5 py-1.5 focus-within:border-focus-ring">
                  <input
                    className="min-w-0 flex-1 bg-transparent px-1 py-1 text-sm text-fg outline-none placeholder:text-fg-subtle"
                    placeholder={inspecting ? t.query : t.search}
                    aria-label={inspecting ? t.query : t.search}
                    ref={search}
                    maxLength={500}
                    value={recording ? dictation.words.join(" ") : query}
                    readOnly={recording || sharing}
                    onChange={(e) => changeQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.nativeEvent.isComposing &&
                        !e.repeat &&
                        rows.length === 1 &&
                        rows[0]
                      ) {
                        e.preventDefault();
                        select(rows[0].label, rows[0].index);
                      }
                    }}
                  />
                  {!sharing ? (
                    <div className="shrink-0 rounded-lg hover:bg-hover [&_button>span]:hidden [&_button[aria-disabled=true]]:cursor-not-allowed [&_button[aria-disabled=true]]:opacity-45 [&_button[aria-pressed=true]]:text-danger">
                      <DictationButton controller={dictation} />
                    </div>
                  ) : null}
                </div>
                {dictation.error ? (
                  <p role="alert" className="mx-4 mt-2 text-xs text-danger">
                    {shell(dictation.error.key, dictation.error.vars)}
                  </p>
                ) : null}
                {inspecting ? (
                  <div className="desktop-assist-options flex items-center justify-between gap-2 px-4 pt-3 pb-1.5 text-xs text-fg-muted">
                    <span>{t.controls}</span>
                    {canAsk && !sharing ? (
                      <button
                        className={button}
                        type="button"
                        onClick={() => setShareModel(model.id)}
                      >
                        <IconSparkles size={14} />
                        {t.ask}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="h-2" />
                )}
                {suggestion !== undefined && !sharing ? (
                  <p role="status" className="px-4 py-1 text-xs text-fg-muted">
                    {suggestion > 0 ? t.suggest : suggestion === 0 ? t.none : t.modelError}
                  </p>
                ) : null}
                <div className="scroll-thin min-h-14 max-h-72 overflow-y-auto px-2 pb-2">
                  {rows.map((row) => (
                    <button
                      key={row.index}
                      type="button"
                      disabled={!interactive}
                      className="group flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-60"
                      onClick={() => select(row.label, row.index)}
                    >
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-chip font-mono text-xs text-fg-muted">
                        {row.index}
                      </span>
                      <bdi className="min-w-0 flex-1 break-words">{row.label}</bdi>
                      <IconArrowRight
                        className="shrink-0 text-fg-subtle opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                        size={15}
                      />
                    </button>
                  ))}
                  {!rows.length ? <p className="px-2 py-4 text-fg-muted">{t.empty}</p> : null}
                </div>
                {sharing && model ? (
                  <div className="flex flex-col gap-2 border-border border-t p-4">
                    <p className="break-words">
                      {t.share} <strong>{model.id}</strong>?
                    </p>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        className={button}
                        onClick={() => setShareModel(undefined)}
                      >
                        {t.cancel}
                      </button>
                      <button
                        type="button"
                        className={`${button} bg-accent/15 text-accent`}
                        onClick={() =>
                          void request({
                            kind: "suggest",
                            model: model.id,
                            query,
                            session: id.current,
                          })
                        }
                      >
                        {t.send}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="desktop-assist-confirmation flex items-center justify-between gap-2 border-border border-t px-4 py-3 text-xs text-fg-muted">
                    <span>{recording ? t.voice : inspecting ? t.review : t.privacy}</span>
                    {recording ? (
                      <button className={button} type="button" onClick={dictation.cancel}>
                        {t.cancel}
                      </button>
                    ) : null}
                  </div>
                )}
              </>
            ) : (
              <p role="status" className="px-4 pt-2 pb-5">
                {inspecting ? t.noControls : t.noWindows}
              </p>
            )
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
