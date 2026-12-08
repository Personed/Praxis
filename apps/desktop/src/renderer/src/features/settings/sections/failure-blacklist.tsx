import { IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FailureBlacklistEntry } from "../../../../../shared/contracts";
import { CHATS_WORKSPACE_ID } from "../../../../../shared/contracts";
import { type SettingsTextFn, settingsTextFor, useSettingsText } from "../../../lib/settingsText";
import { uiIntlLocale } from "../../../lib/uiIntl";
import { SettingsPageHeader } from "../settings-layout";

const defaultT = settingsTextFor();

export function failureBlacklistAvailable(workspaceId: string | undefined): boolean {
  return Boolean(workspaceId && workspaceId !== CHATS_WORKSPACE_ID);
}

/** Count active entries that share a strategy_code (clear scope). */
export function countEntriesForStrategy(
  entries: readonly FailureBlacklistEntry[],
  strategyCode: string,
): number {
  return entries.filter((entry) => entry.strategyCode === strategyCode).length;
}

/** Button label making multi-entry clear scope explicit. */
export function formatClearStrategyLabel(count: number, t: SettingsTextFn = defaultT): string {
  return t.plural("settings.failureBlacklist.clearStrategy", count);
}

/** Confirm copy naming strategy + number of entries that will be cleared. */
export function buildClearStrategyConfirmMessage(
  strategyCode: string,
  count: number,
  t: SettingsTextFn = defaultT,
): string {
  return t.plural("settings.failureBlacklist.clearStrategyConfirm", count, {
    strategy: strategyCode,
  });
}

/** Human-readable remaining TTL for an active soft-blacklist entry. */
export function formatBlacklistTtlRemaining(
  expiresAt: string,
  now: Date = new Date(),
  t: SettingsTextFn = defaultT,
): string {
  const remainingMs = Date.parse(expiresAt) - now.getTime();
  if (!Number.isFinite(remainingMs)) return t("settings.failureBlacklist.ttlUnknown");
  if (remainingMs <= 0) return t("settings.failureBlacklist.ttlExpired");
  const totalMinutes = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) {
    return hours > 0
      ? t.plural("settings.failureBlacklist.ttlDaysHours", days, { hours })
      : t.plural("settings.failureBlacklist.ttlDays", days);
  }
  if (hours >= 1) {
    return minutes > 0
      ? t.plural("settings.failureBlacklist.ttlHoursMinutes", hours, { minutes })
      : t.plural("settings.failureBlacklist.ttlHours", hours);
  }
  return t.plural("settings.failureBlacklist.ttlMinutes", Math.max(1, minutes));
}

export function formatBlacklistExpiryDate(expiresAt: string, t: SettingsTextFn = defaultT): string {
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return t("settings.failureBlacklist.dateUnavailable");
  return new Intl.DateTimeFormat(uiIntlLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatRevisionScope(
  entry: FailureBlacklistEntry,
  t: SettingsTextFn = defaultT,
): string {
  if (entry.revisionKind === "revision" && entry.revision)
    return t("settings.failureBlacklist.revisionScope", {
      revision: entry.revision.slice(0, 12),
    });
  if (entry.revisionKind === "workspace_unscoped")
    return t("settings.failureBlacklist.scopeWorkspaceUnscoped");
  return t("settings.failureBlacklist.scopeLegacy");
}

export function formatBlacklistSeenDate(iso: string, t: SettingsTextFn = defaultT): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return t("settings.failureBlacklist.dateUnavailable");
  return new Intl.DateTimeFormat(uiIntlLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export type FailureBlacklistViewState =
  | { status: "unavailable" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "loaded"; entries: FailureBlacklistEntry[] };

type PendingClear =
  | { kind: "all" }
  | { kind: "strategy"; strategyCode: string; count: number }
  | null;

export function FailureBlacklistView({
  onRefresh,
  onClearAll,
  onClearStrategy,
  onCancelClear,
  pendingClear = null,
  state,
  clearing = false,
  clearError = null,
  t = defaultT,
}: {
  onRefresh(): void;
  onClearAll?(): void;
  onClearStrategy?(strategyCode: string): void;
  onCancelClear?(): void;
  pendingClear?: PendingClear;
  state: FailureBlacklistViewState;
  clearing?: boolean;
  clearError?: string | null;
  t?: SettingsTextFn;
}) {
  const actionsDisabled = clearing || state.status === "loading";
  const confirmingClearAll = pendingClear?.kind === "all";

  return (
    <>
      <SettingsPageHeader
        actions={
          state.status !== "unavailable" ? (
            <>
              {state.status === "loaded" && state.entries.length > 0 && onClearAll ? (
                confirmingClearAll ? (
                  <>
                    <button
                      className="flex h-8 items-center gap-1.5 rounded-md bg-danger/10 px-2.5 text-xs text-danger transition-colors hover:bg-danger/20 disabled:cursor-wait disabled:opacity-50"
                      disabled={actionsDisabled}
                      onClick={onClearAll}
                      type="button"
                    >
                      {t("settings.failureBlacklist.confirmClearAll")}
                    </button>
                    {onCancelClear ? (
                      <button
                        className="flex h-8 items-center gap-1.5 rounded-md bg-chip px-2.5 text-xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
                        disabled={actionsDisabled}
                        onClick={onCancelClear}
                        type="button"
                      >
                        {t("settings.failureBlacklist.cancel")}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <button
                    className="flex h-8 items-center gap-1.5 rounded-md bg-chip px-2.5 text-xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
                    disabled={actionsDisabled}
                    onClick={onClearAll}
                    type="button"
                  >
                    {t("settings.failureBlacklist.clearAll")}
                  </button>
                )
              ) : null}
              <button
                aria-label={t("settings.failureBlacklist.refreshAria")}
                className="flex h-8 items-center gap-1.5 rounded-md bg-chip px-2.5 text-xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
                disabled={actionsDisabled}
                onClick={onRefresh}
                type="button"
              >
                <IconRefresh
                  aria-hidden
                  className={
                    state.status === "loading" || clearing
                      ? "animate-spin motion-reduce:animate-pulse"
                      : ""
                  }
                  size={14}
                />
                {t("settings.failureBlacklist.refresh")}
              </button>
            </>
          ) : undefined
        }
        title={t("settings.failureBlacklist.title")}
      />
      {confirmingClearAll ? (
        <div
          className="mb-4 rounded-xl border border-danger/20 bg-danger/5 px-4 py-3 text-xs text-fg"
          role="status"
        >
          {t("settings.failureBlacklist.clearAllConfirm")}
        </div>
      ) : null}
      {clearError ? (
        <div
          className="mb-4 flex flex-col items-start gap-2 rounded-xl border border-danger/20 bg-danger/5 p-4"
          role="alert"
        >
          <p className="text-sm text-fg">{clearError}</p>
        </div>
      ) : null}
      {state.status === "unavailable" ? (
        <div className="settings-group p-5 text-sm text-fg-muted">
          {t("settings.failureBlacklist.chooseWorkspace")}
        </div>
      ) : state.status === "loading" ? (
        <div
          aria-live="polite"
          className="flex min-h-28 items-center justify-center gap-2 settings-group text-sm text-fg-muted"
          role="status"
        >
          <IconRefresh aria-hidden className="animate-spin motion-reduce:animate-pulse" size={16} />
          {t("settings.failureBlacklist.loading")}
        </div>
      ) : state.status === "error" ? (
        <div
          className="flex flex-col items-start gap-3 rounded-xl border border-danger/20 bg-danger/5 p-5"
          role="alert"
        >
          <p className="text-sm text-fg">{t("settings.failureBlacklist.loadError")}</p>
          <button
            className="h-8 rounded-md bg-chip px-3 text-xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
            disabled={clearing}
            onClick={onRefresh}
            type="button"
          >
            {t("settings.failureBlacklist.tryAgain")}
          </button>
        </div>
      ) : (
        <FailureBlacklistResults
          clearing={clearing}
          entries={state.entries}
          onClearStrategy={(strategyCode) => void onClearStrategy?.(strategyCode)}
          pendingClear={pendingClear}
          t={t}
          {...(onCancelClear ? { onCancelClear } : {})}
        />
      )}
    </>
  );
}

function FailureBlacklistResults({
  entries,
  onClearStrategy,
  onCancelClear,
  pendingClear,
  clearing,
  t,
}: {
  entries: FailureBlacklistEntry[];
  onClearStrategy?(strategyCode: string): void;
  onCancelClear?(): void;
  pendingClear?: PendingClear;
  clearing: boolean;
  t: SettingsTextFn;
}) {
  return (
    <div className="space-y-5">
      <section className="settings-group p-4">
        <p className="font-medium text-fg text-sm">{t("settings.failureBlacklist.softTitle")}</p>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">
          {t("settings.failureBlacklist.softDescription")}
        </p>
        <p className="mt-2 text-xs text-fg-muted">
          {t.plural("settings.failureBlacklist.activeEntries", entries.length)}
        </p>
      </section>

      {entries.length === 0 ? (
        <section className="settings-group p-5" role="status">
          <h3 className="font-medium text-fg text-sm">
            {t("settings.failureBlacklist.emptyTitle")}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">
            {t("settings.failureBlacklist.emptyDescription")}
          </p>
        </section>
      ) : (
        <div className="grid min-w-0 gap-3">
          {entries.map((entry) => (
            <FailureBlacklistRow
              clearing={clearing}
              confirming={
                pendingClear?.kind === "strategy" &&
                pendingClear.strategyCode === entry.strategyCode
              }
              entry={entry}
              key={entry.id}
              strategyEntryCount={countEntriesForStrategy(entries, entry.strategyCode)}
              t={t}
              {...(onClearStrategy ? { onClearStrategy } : {})}
              {...(onCancelClear ? { onCancelClear } : {})}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FailureBlacklistRow({
  entry,
  onClearStrategy,
  onCancelClear,
  confirming = false,
  strategyEntryCount,
  clearing,
  t,
}: {
  entry: FailureBlacklistEntry;
  onClearStrategy?(strategyCode: string): void;
  onCancelClear?(): void;
  confirming?: boolean;
  strategyEntryCount: number;
  clearing: boolean;
  t: SettingsTextFn;
}) {
  const clearLabel = formatClearStrategyLabel(strategyEntryCount, t);
  return (
    <article className="min-w-0 settings-group p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-mono text-sm text-fg">{entry.strategyCode}</h3>
            <span className="rounded-full border border-hairline-soft px-2 py-0.5 text-2xs text-fg-muted">
              {t("settings.failureBlacklist.softBadge")}
            </span>
          </div>
          {entry.hypothesisCode ? (
            <p className="mt-1 font-mono text-xs text-fg-muted">
              {t("settings.failureBlacklist.hypothesis", { code: entry.hypothesisCode })}
            </p>
          ) : null}
        </div>
        {onClearStrategy ? (
          confirming ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                aria-label={t("settings.failureBlacklist.confirmClearStrategyAria", {
                  label: clearLabel,
                  strategy: entry.strategyCode,
                })}
                className="h-7 shrink-0 rounded-md bg-danger/10 px-2.5 text-2xs text-danger transition-colors hover:bg-danger/20 disabled:cursor-wait disabled:opacity-50"
                disabled={clearing}
                onClick={() => onClearStrategy(entry.strategyCode)}
                type="button"
              >
                {t("settings.failureBlacklist.confirmClear")}
              </button>
              {onCancelClear ? (
                <button
                  className="h-7 shrink-0 rounded-md bg-chip px-2.5 text-2xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
                  disabled={clearing}
                  onClick={onCancelClear}
                  type="button"
                >
                  {t("settings.failureBlacklist.cancel")}
                </button>
              ) : null}
            </div>
          ) : (
            <button
              aria-label={t("settings.failureBlacklist.clearStrategyAria", {
                label: clearLabel,
                strategy: entry.strategyCode,
              })}
              className="h-7 shrink-0 rounded-md bg-chip px-2.5 text-2xs text-fg-muted transition-colors hover:bg-chip-strong hover:text-fg disabled:cursor-wait disabled:opacity-50"
              disabled={clearing}
              onClick={() => onClearStrategy(entry.strategyCode)}
              type="button"
            >
              {clearLabel}
            </button>
          )
        ) : null}
      </div>
      {confirming ? (
        <p className="mt-2 text-xs text-danger" role="status">
          {buildClearStrategyConfirmMessage(entry.strategyCode, strategyEntryCount, t)}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-2xs text-fg-muted">
        <span>{t.plural("settings.failureBlacklist.hit", entry.hitCount)}</span>
        <span title={formatBlacklistExpiryDate(entry.expiresAt, t)}>
          {t("settings.failureBlacklist.ttl", {
            remaining: formatBlacklistTtlRemaining(entry.expiresAt, new Date(), t),
          })}
        </span>
        <span>
          {t("settings.failureBlacklist.expires", {
            date: formatBlacklistExpiryDate(entry.expiresAt, t),
          })}
        </span>
        <span>
          {t("settings.failureBlacklist.lastSeen", {
            date: formatBlacklistSeenDate(entry.lastSeenAt, t),
          })}
        </span>
        <span title={entry.revision ?? undefined}>{formatRevisionScope(entry, t)}</span>
        {entry.sourceRunId ? (
          <span>{t("settings.failureBlacklist.sourceRun", { runId: entry.sourceRunId })}</span>
        ) : null}
      </div>
    </article>
  );
}

export function FailureBlacklistSettingsPanel({
  workspaceId,
}: {
  workspaceId?: string | undefined;
}) {
  const t = useSettingsText();
  const [state, setState] = useState<FailureBlacklistViewState>(() =>
    failureBlacklistAvailable(workspaceId) ? { status: "loading" } : { status: "unavailable" },
  );
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [pendingClear, setPendingClear] = useState<PendingClear>(null);
  const requestId = useRef(0);
  const entriesRef = useRef<FailureBlacklistEntry[]>([]);

  const load = useCallback(async (): Promise<void> => {
    const currentRequestId = ++requestId.current;
    if (!failureBlacklistAvailable(workspaceId) || !workspaceId) {
      setState({ status: "unavailable" });
      entriesRef.current = [];
      return;
    }
    setState({ status: "loading" });
    try {
      const entries = await window.modus.harnessInsights.listFailureBlacklist({ workspaceId });
      if (currentRequestId === requestId.current) {
        entriesRef.current = entries;
        setState({ status: "loaded", entries });
      }
    } catch {
      if (currentRequestId === requestId.current) {
        entriesRef.current = [];
        setState({ status: "error" });
      }
    }
  }, [workspaceId]);

  useEffect(() => {
    setPendingClear(null);
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  const runClear = useCallback(
    async (action: () => Promise<unknown>, failureMessage: string): Promise<void> => {
      setClearing(true);
      setClearError(null);
      try {
        await action();
        await load();
      } catch {
        setClearError(failureMessage);
      } finally {
        setClearing(false);
      }
    },
    [load],
  );

  return (
    <FailureBlacklistView
      clearError={clearError}
      clearing={clearing}
      onCancelClear={() => setPendingClear(null)}
      onClearAll={async () => {
        if (!workspaceId || clearing) return;
        if (pendingClear?.kind !== "all") {
          setClearError(null);
          setPendingClear({ kind: "all" });
          return;
        }
        setPendingClear(null);
        await runClear(
          () =>
            window.modus.harnessInsights.clearFailureBlacklist({
              workspaceId,
              clearAll: true,
            }),
          t("settings.failureBlacklist.clearAllError"),
        );
      }}
      onClearStrategy={async (strategyCode) => {
        if (!workspaceId || clearing) return;
        const count = countEntriesForStrategy(entriesRef.current, strategyCode);
        if (count < 1) return;
        if (pendingClear?.kind !== "strategy" || pendingClear.strategyCode !== strategyCode) {
          setClearError(null);
          setPendingClear({ kind: "strategy", strategyCode, count });
          return;
        }
        setPendingClear(null);
        await runClear(
          () =>
            window.modus.harnessInsights.clearFailureBlacklist({
              workspaceId,
              strategyCode,
            }),
          t("settings.failureBlacklist.clearStrategyError", { strategy: strategyCode }),
        );
      }}
      onRefresh={() => {
        if (clearing) return;
        setPendingClear(null);
        setClearError(null);
        void load();
      }}
      pendingClear={pendingClear}
      state={state}
      t={t}
    />
  );
}
