import {
  IconArrowLeft,
  IconCheck,
  IconChevronRight,
  IconHistory,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModusApi } from "../../../../preload/types";
import { localDateTimeToInstant } from "../../../../shared/automation-schedule";
import type {
  AutomationDefinition,
  AutomationExecution,
  AutomationSchedule,
  CreateAutomationRequest,
} from "../../../../shared/automations";
import type { AgentInfo, ModelInfo, WorkspaceInfo } from "../../../../shared/contracts";
import { SelectControl } from "../../components/ui/SelectControl";
import { cn } from "../../lib/cn";
import { useShellText } from "../../lib/shellText";
import { usePortuguese, useUiLocale } from "../../lib/uiLocale";
import { ContextModules } from "../contextual/ContextModules";

type AutomationApi = ModusApi["automations"];
type Screen = { kind: "list" } | { kind: "detail"; id: string } | { kind: "editor"; id?: string };
type AutomationFormInput = Omit<CreateAutomationRequest, "thinkingVariant"> & {
  thinkingVariant?: string | null;
};
type AutomationHistoryState = {
  automationId: string;
  requestGeneration: number;
  entries: AutomationExecution[];
  loading: boolean;
};

const FIELD_CLASS =
  "w-full rounded-lg bg-hover/60 px-3 py-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-focus-ring/35";
const SELECT_CLASS = cn("flex h-10 items-center justify-between gap-2", FIELD_CLASS);
const BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-sm text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring/35 disabled:pointer-events-none disabled:opacity-45";
const PRIMARY_BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-on-accent outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus-ring/35 disabled:pointer-events-none disabled:opacity-45";

export function AutomationsPage({
  api,
  workspaces,
  agents,
  models,
  defaultModelId,
  activeWorkspaceId,
  activeAgentId,
  onOpenConversation,
}: {
  api: AutomationApi;
  workspaces: WorkspaceInfo[];
  agents: AgentInfo[];
  models: ModelInfo[];
  defaultModelId: string;
  activeWorkspaceId?: string | undefined;
  activeAgentId?: string | undefined;
  onOpenConversation(sessionId: string): void;
}) {
  const t = useShellText();
  const pt = usePortuguese();
  const locale = useUiLocale();
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [definitions, setDefinitions] = useState<AutomationDefinition[]>([]);
  const [history, setHistory] = useState<AutomationHistoryState | null>(null);
  const historyRequestGeneration = useRef(0);
  const selectedAutomationId = screen.kind === "detail" ? screen.id : undefined;
  const selectedAutomationIdRef = useRef(selectedAutomationId);
  selectedAutomationIdRef.current = selectedAutomationId;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const selected =
    screen.kind === "detail" || screen.kind === "editor"
      ? definitions.find((definition) => definition.id === screen.id)
      : undefined;

  const refreshDefinitions = useCallback(async () => {
    try {
      setDefinitions(await api.list());
      setError(null);
    } catch (cause) {
      setError(automationErrorMessage(cause, t));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  const refreshHistory = useCallback(
    async (id: string) => {
      if (selectedAutomationIdRef.current !== id) return;
      const requestGeneration = ++historyRequestGeneration.current;
      setHistory({ automationId: id, requestGeneration, entries: [], loading: true });
      try {
        const entries = await api.history(id, 50);
        if (
          historyRequestGeneration.current !== requestGeneration ||
          selectedAutomationIdRef.current !== id
        ) {
          return;
        }
        setHistory({ automationId: id, requestGeneration, entries, loading: false });
      } catch (cause) {
        if (
          historyRequestGeneration.current === requestGeneration &&
          selectedAutomationIdRef.current === id
        ) {
          setHistory({ automationId: id, requestGeneration, entries: [], loading: false });
          setError(automationErrorMessage(cause, t));
        }
      }
    },
    [api, t],
  );

  useEffect(() => {
    void refreshDefinitions();
    return api.onEvent((event) => {
      void refreshDefinitions();
      const selectedId = selectedAutomationIdRef.current;
      if (selectedId && event.type === "execution-changed") void refreshHistory(selectedId);
    });
  }, [api, refreshDefinitions, refreshHistory]);

  useEffect(() => {
    setConfirmingDeleteId(null);
    if (screen.kind === "detail") void refreshHistory(screen.id);
    else setHistory(null);
    return () => {
      historyRequestGeneration.current += 1;
    };
  }, [refreshHistory, screen]);

  const openEditor = (id?: string) => {
    setError(null);
    setScreen(id ? { kind: "editor", id } : { kind: "editor" });
  };

  async function saveDefinition(input: AutomationFormInput, existing?: AutomationDefinition) {
    try {
      setError(null);
      let saved: AutomationDefinition;
      if (existing) {
        saved = await api.update({
          id: existing.id,
          revision: existing.revision,
          patch: input,
        });
      } else {
        const { thinkingVariant, ...definition } = input;
        saved = await api.create({
          ...definition,
          ...(typeof thinkingVariant === "string" ? { thinkingVariant } : {}),
        });
      }
      await refreshDefinitions();
      setScreen({ kind: "detail", id: saved.id });
    } catch (cause) {
      setError(automationErrorMessage(cause, t));
      throw cause;
    }
  }

  if (screen.kind === "editor") {
    if (screen.id && !selected) {
      return (
        <PageFrame title={t("automation.title")}>
          <p className="text-sm text-fg-muted">{loading ? "…" : t("automation.empty")}</p>
        </PageFrame>
      );
    }
    return (
      <AutomationEditor
        agents={agents}
        activeAgentId={activeAgentId}
        activeWorkspaceId={activeWorkspaceId}
        defaultModelId={defaultModelId}
        error={error}
        initial={selected}
        models={models}
        onCancel={() =>
          setScreen(selected ? { kind: "detail", id: selected.id } : { kind: "list" })
        }
        onSave={(input) => saveDefinition(input, selected)}
        t={t}
        workspaces={workspaces}
      />
    );
  }

  if (screen.kind === "detail" && selected) {
    const selectedHistory = history?.automationId === selected.id ? history : undefined;
    const settled =
      selectedHistory?.entries
        .filter(
          (entry) =>
            entry.automationId === selected.id &&
            (entry.status === "failed" || entry.status === "completed"),
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) ?? [];
    const latest = settled[0];
    const previous = settled.find(
      (entry) => entry.id !== latest?.id && entry.status === "completed",
    );
    const activeExecution = selectedHistory?.entries.find((entry) => isActive(entry.status));
    const isConfirmingDelete = confirmingDeleteId === selected.id;
    const isDeleting = deletingId === selected.id;
    return (
      <PageFrame
        back={() => setScreen({ kind: "list" })}
        title={selected.name}
        backLabel={t("automation.back")}
        t={t}
      >
        {error ? <InlineError>{error}</InlineError> : null}
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={BUTTON_CLASS}
            onClick={() =>
              void api
                .setEnabled(selected.id, !selected.enabled)
                .then(refreshDefinitions)
                .catch((cause) => setError(automationErrorMessage(cause, t)))
            }
            type="button"
          >
            {selected.enabled ? t("automation.pause") : t("automation.resume")}
          </button>
          {activeExecution ? (
            <button
              className={BUTTON_CLASS}
              onClick={() =>
                void api
                  .stop(activeExecution.id)
                  .catch((cause) => setError(automationErrorMessage(cause, t)))
              }
              type="button"
            >
              <IconPlayerStop size={15} /> {t("automation.stop")}
            </button>
          ) : (
            <button
              className={BUTTON_CLASS}
              onClick={() =>
                void api
                  .runNow(selected.id)
                  .then(refreshDefinitions)
                  .then(() => refreshHistory(selected.id))
                  .catch((cause) => setError(automationErrorMessage(cause, t)))
              }
              type="button"
            >
              <IconPlayerPlay size={15} /> {t("automation.runNow")}
            </button>
          )}
          <button className={BUTTON_CLASS} onClick={() => openEditor(selected.id)} type="button">
            {t("automation.edit")}
          </button>
          {isConfirmingDelete ? (
            <>
              <button
                className={cn(
                  BUTTON_CLASS,
                  "bg-danger/10 text-danger hover:bg-danger/20 hover:text-danger",
                )}
                disabled={isDeleting}
                onClick={() => {
                  const targetId = selected.id;
                  setDeletingId(targetId);
                  setError(null);
                  void api
                    .delete(targetId)
                    .then(() => {
                      setConfirmingDeleteId((current) => (current === targetId ? null : current));
                      if (selectedAutomationIdRef.current === targetId) {
                        setScreen({ kind: "list" });
                      }
                      return refreshDefinitions();
                    })
                    .catch((cause) => {
                      setConfirmingDeleteId((current) => (current === targetId ? null : current));
                      setError(automationErrorMessage(cause, t));
                    })
                    .finally(() => {
                      setDeletingId((current) => (current === targetId ? null : current));
                    });
                }}
                type="button"
              >
                <IconTrash size={15} /> {t("automation.delete")}
              </button>
              <button
                className={BUTTON_CLASS}
                disabled={isDeleting}
                onClick={() => setConfirmingDeleteId(null)}
                type="button"
              >
                {t("automation.cancel")}
              </button>
            </>
          ) : (
            <button
              aria-label={t("automation.delete")}
              className={cn(BUTTON_CLASS, "text-danger hover:text-danger")}
              disabled={isDeleting}
              onClick={() => setConfirmingDeleteId(selected.id)}
              type="button"
            >
              <IconTrash size={15} />
            </button>
          )}
        </div>
        {isConfirmingDelete ? (
          <p className="mt-2 text-xs text-danger" role="status">
            {t("automation.deleteConfirm")}
          </p>
        ) : null}
        <section className="mt-5 flex flex-col gap-4">
          <p className="whitespace-pre-wrap text-sm leading-6 text-fg">{selected.instruction}</p>
          <dl className="grid gap-x-8 gap-y-3 rounded-lg bg-hover/40 px-4 py-4 text-sm sm:grid-cols-2">
            <DetailField
              label={t("automation.schedule")}
              value={describeSchedule(selected.schedule, selected.timeZone)}
            />
            <DetailField
              label={t("automation.next")}
              value={selected.nextOccurrenceAt ? formatDate(selected.nextOccurrenceAt) : "—"}
            />
            <DetailField
              label={t("automation.project")}
              value={workspaceName(workspaces, selected.workspaceId)}
            />
            <DetailField
              label={t("automation.agent")}
              value={agentName(agents, selected.agentId)}
            />
            <DetailField label={t("automation.model")} value={selected.modelId} />
          </dl>
        </section>
        <section className="mt-6">
          {latest?.status === "failed" && previous && !selectedHistory?.loading ? (
            <div className="mb-4">
              <ContextModules
                surface="automations"
                scope={selected.workspaceId}
                items={[
                  {
                    id: "history",
                    icon: <IconHistory size={16} />,
                    title: pt
                      ? "Falha recente e último sucesso"
                      : "Recent failure and last success",
                    source: pt
                      ? "Histórico da automação · versão da configuração"
                      : "Automation history · configuration revision",
                    body: (
                      <div className="grid gap-1">
                        {[latest, previous].map((entry) => (
                          <div key={entry.id} className="flex flex-wrap items-center gap-2">
                            <span
                              className={entry.status === "failed" ? "text-danger" : "text-success"}
                            >
                              {statusLabel(entry.status, t)}
                            </span>
                            <span>
                              {formatDate(entry.startedAt ?? entry.createdAt)} · v
                              {entry.automationRevision}
                            </span>
                            {entry.sessionId ? (
                              <button
                                className="ml-auto rounded-md bg-chip px-2 py-1 hover:bg-hover"
                                onClick={() => {
                                  if (entry.sessionId) onOpenConversation(entry.sessionId);
                                }}
                                type="button"
                              >
                                {t("automation.openConversation")}
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          ) : null}
          <h3 className="mb-2 text-sm font-medium text-fg">{t("automation.history")}</h3>
          {!selectedHistory || selectedHistory.loading ? (
            <p className="py-3 text-sm text-fg-muted">…</p>
          ) : selectedHistory.entries.length === 0 ? (
            <p className="py-3 text-sm text-fg-muted">{t("automation.noHistory")}</p>
          ) : (
            <ul className="-mx-3 flex flex-col gap-1">
              {selectedHistory.entries.map((execution) => (
                <li
                  className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-hover/40"
                  key={execution.id}
                >
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", statusDot(execution.status))}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-fg">{statusLabel(execution.status, t)}</p>
                    <p className="mt-0.5 text-xs text-fg-muted">
                      {formatDate(execution.startedAt ?? execution.createdAt)}
                    </p>
                    {execution.error ? (
                      <p className="mt-1 truncate text-xs text-danger">{execution.error}</p>
                    ) : null}
                  </div>
                  {execution.sessionId ? (
                    <button
                      className={BUTTON_CLASS}
                      onClick={() => {
                        if (execution.sessionId) onOpenConversation(execution.sessionId);
                      }}
                      type="button"
                    >
                      {t("automation.openConversation")} <IconChevronRight size={14} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </PageFrame>
    );
  }

  const commonZone = definitions.every((row) => row.timeZone === definitions[0]?.timeZone)
    ? definitions[0]?.timeZone
    : undefined;

  return (
    <PageFrame
      actions={
        <button className={PRIMARY_BUTTON_CLASS} onClick={() => openEditor()} type="button">
          <IconPlus size={16} /> {t("automation.create")}
        </button>
      }
      title={t("automation.title")}
      sectionLabel={`Praxis     /     ${t("shell.routines")}`}
      subtitle={
        <>
          {t("automation.subtitle")}
          {commonZone ? <span className="automation-zone">{commonZone}</span> : null}
        </>
      }
    >
      {error ? <InlineError>{error}</InlineError> : null}
      {loading ? (
        <p className="py-4 text-sm text-fg-muted">…</p>
      ) : definitions.length === 0 ? (
        <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-center">
          <p className="text-sm text-fg-muted">{t("automation.empty")}</p>
        </div>
      ) : (
        <ul className="automation-list">
          {definitions.map((definition) => {
            const { time, repeat } = scheduleDisplay(
              definition.schedule,
              definition.timeZone,
              t,
              locale,
            );
            const workspace = workspaceName(workspaces, definition.workspaceId);
            const agent = agentName(agents, definition.agentId);
            return (
              <li key={definition.id}>
                <button
                  className="flex w-full min-w-0 items-center text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring/35"
                  data-active={definition.enabled}
                  onClick={() => setScreen({ kind: "detail", id: definition.id })}
                  type="button"
                >
                  <span className="automation-clock">
                    {time}
                    <small>{repeat}</small>
                  </span>
                  <span className="automation-data min-w-0 flex-1">
                    <span className="block truncate" title={definition.name}>
                      {definition.name}
                    </span>
                    <span
                      className="block truncate"
                      title={[workspace, agent, definition.timeZone].join(" / ")}
                    >
                      {workspace}
                      {"   /   "}
                      {agent}
                      {commonZone ? null : `   /   ${definition.timeZone}`}
                    </span>
                  </span>
                  <span className="automation-state">
                    {definition.enabled ? t("automation.enabled") : t("automation.paused")}
                  </span>
                  <IconChevronRight aria-hidden size={16} className="shrink-0 text-fg-muted" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </PageFrame>
  );
}

function PageFrame({
  actions,
  back,
  backLabel,
  children,
  sectionLabel,
  subtitle,
  title,
  t,
}: {
  actions?: React.ReactNode;
  back?: () => void;
  backLabel?: string;
  children: React.ReactNode;
  sectionLabel?: string;
  subtitle?: React.ReactNode;
  title: string;
  t?: ReturnType<typeof useShellText>;
}) {
  return (
    <main
      data-automation-overview={sectionLabel ? true : undefined}
      className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 py-7 sm:px-10"
    >
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-6 flex min-h-9 items-start justify-between gap-3">
          <div className="min-w-0">
            {back ? (
              <button
                className="mb-2 inline-flex items-center gap-1 text-xs text-fg-muted transition-colors hover:text-fg"
                onClick={back}
                type="button"
              >
                <IconArrowLeft size={14} /> {backLabel ?? t?.("automation.back")}
              </button>
            ) : null}
            <h1 data-section-label={sectionLabel} className="text-lg font-medium text-fg">
              {title}
            </h1>
            {subtitle ? <p className="mt-1 text-sm text-fg-muted">{subtitle}</p> : null}
          </div>
          {actions}
        </header>
        {children}
      </div>
    </main>
  );
}

function AutomationEditor({
  agents,
  activeAgentId,
  activeWorkspaceId,
  defaultModelId,
  error,
  initial,
  models,
  onCancel,
  onSave,
  t,
  workspaces,
}: {
  agents: AgentInfo[];
  activeAgentId?: string | undefined;
  activeWorkspaceId?: string | undefined;
  defaultModelId: string;
  error: string | null;
  initial?: AutomationDefinition | undefined;
  models: ModelInfo[];
  onCancel(): void;
  onSave(input: AutomationFormInput): Promise<void>;
  t: ReturnType<typeof useShellText>;
  workspaces: WorkspaceInfo[];
}) {
  const projects = workspaces.filter((workspace) => !workspace.inbox);
  const availableModels = models.filter(
    (model) => model.available && model.enabled && model.configured,
  );
  const firstSchedule = initial?.schedule;
  const [name, setName] = useState(initial?.name ?? "");
  const [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [workspaceId, setWorkspaceId] = useState(
    initial?.workspaceId ?? activeWorkspaceId ?? projects[0]?.id ?? "",
  );
  const [agentId, setAgentId] = useState(initial?.agentId ?? activeAgentId ?? "");
  const [modelId, setModelId] = useState(initial?.modelId ?? defaultModelId);
  const [timeZone, setTimeZone] = useState(
    initial?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [kind, setKind] = useState<AutomationSchedule["kind"]>(firstSchedule?.kind ?? "daily");
  const [atLocal, setAtLocal] = useState(
    firstSchedule?.kind === "once"
      ? toLocalInput(firstSchedule.at, initial?.timeZone ?? timeZone)
      : "",
  );
  const [localTime, setLocalTime] = useState(
    firstSchedule && firstSchedule.kind !== "once" ? firstSchedule.localTime : "09:00",
  );
  const [days, setDays] = useState<number[]>(
    firstSchedule?.kind === "weekly" ? firstSchedule.daysOfWeek : [1],
  );
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const selectedModel = useMemo(
    () => availableModels.find((model) => model.id === modelId),
    [availableModels, modelId],
  );

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    const workspace = projects.find((entry) => entry.id === workspaceId);
    if (!workspace) return setLocalError(t("automation.projectRequired"));
    if (!selectedModel) return setLocalError(t("automation.modelRequired"));
    let schedule: AutomationSchedule;
    if (kind === "once") {
      const at = localDateTimeToInstant(atLocal, timeZone);
      if (!at) return setLocalError(t("automation.invalidLocalTime"));
      schedule = { kind: "once", at };
    } else if (kind === "daily") {
      schedule = { kind: "daily", localTime };
    } else {
      if (days.length === 0) return setLocalError(t("automation.daysRequired"));
      schedule = { kind: "weekly", daysOfWeek: days, localTime };
    }
    const nextOccurrence =
      schedule.kind === "once" ? Date.parse(schedule.at) : Number.POSITIVE_INFINITY;
    if (nextOccurrence <= Date.now()) return setLocalError(t("automation.futureRequired"));
    const keepThinking = initial?.modelId === selectedModel.id;
    const changedModel = Boolean(initial && !keepThinking);
    const input: AutomationFormInput = {
      name: name.trim(),
      instruction: instruction.trim(),
      schedule,
      timeZone: timeZone.trim(),
      workspaceId,
      agentId: agentId || null,
      providerId: selectedModel.provider,
      modelId: selectedModel.id,
      thinkingLevel: keepThinking ? initial.thinkingLevel : selectedModel.thinkingLevel,
      ...(keepThinking
        ? initial.thinkingVariant
          ? { thinkingVariant: initial.thinkingVariant }
          : {}
        : selectedModel.thinkingVariant
          ? { thinkingVariant: selectedModel.thinkingVariant }
          : changedModel
            ? { thinkingVariant: null }
            : {}),
    };
    setSaving(true);
    try {
      await onSave(input);
    } catch {
      // The parent exposes the error inline and preserves the draft.
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageFrame title={initial?.name ?? t("automation.create")}>
      {error ? <InlineError>{error}</InlineError> : null}
      {localError ? <InlineError>{localError}</InlineError> : null}
      <form className="flex max-w-2xl flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field id="automation-name" label={t("automation.name")}>
          <input
            className={FIELD_CLASS}
            id="automation-name"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </Field>
        <Field id="automation-instruction" label={t("automation.instruction")}>
          <textarea
            className={cn(FIELD_CLASS, "min-h-28 resize-y leading-5")}
            id="automation-instruction"
            maxLength={65_536}
            onChange={(event) => setInstruction(event.target.value)}
            required
            value={instruction}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="automation-project" label={t("automation.project")}>
            <SelectControl
              ariaLabel={t("automation.project")}
              className={SELECT_CLASS}
              id="automation-project"
              onValueChange={setWorkspaceId}
              options={projects.map((workspace) => ({
                label: workspace.displayName,
                value: workspace.id,
              }))}
              placeholder={t("automation.selectProject")}
              required
              value={workspaceId || null}
            />
          </Field>
          <Field id="automation-agent" label={t("automation.agent")}>
            <SelectControl
              ariaLabel={t("automation.agent")}
              className={SELECT_CLASS}
              id="automation-agent"
              onValueChange={setAgentId}
              options={agents
                .filter((agent) => !agent.archivedAt)
                .map((agent) => ({ label: agent.name, value: agent.id }))}
              placeholder="Praxis"
              value={agentId || null}
            />
          </Field>
          <Field id="automation-model" label={t("automation.model")}>
            <SelectControl
              ariaLabel={t("automation.model")}
              className={SELECT_CLASS}
              id="automation-model"
              onValueChange={setModelId}
              options={models.map((model) => {
                const enabled = availableModels.includes(model);
                return {
                  disabled: !enabled,
                  label: `${model.name}${enabled ? "" : ` · ${t("automation.unavailable")}`}`,
                  value: model.id,
                };
              })}
              placeholder={t("automation.selectModel")}
              required
              value={modelId || null}
            />
          </Field>
          <Field id="automation-time-zone" label={t("automation.timeZone")}>
            <input
              className={FIELD_CLASS}
              id="automation-time-zone"
              onChange={(event) => setTimeZone(event.target.value)}
              required
              value={timeZone}
            />
          </Field>
        </div>
        <Field id="automation-schedule" label={t("automation.schedule")}>
          <SelectControl
            ariaLabel={t("automation.schedule")}
            className={SELECT_CLASS}
            id="automation-schedule"
            onValueChange={(next) => setKind(next as AutomationSchedule["kind"])}
            options={[
              { label: t("automation.once"), value: "once" },
              { label: t("automation.daily"), value: "daily" },
              { label: t("automation.weekly"), value: "weekly" },
            ]}
            value={kind}
          />
        </Field>
        {kind === "once" ? (
          <Field id="automation-at" label={`${t("automation.dateTime")} · ${timeZone}`}>
            <input
              className={FIELD_CLASS}
              id="automation-at"
              onChange={(event) => setAtLocal(event.target.value)}
              required
              type="datetime-local"
              value={atLocal}
            />
          </Field>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="automation-time" label={t("automation.time")}>
              <input
                className={FIELD_CLASS}
                id="automation-time"
                onChange={(event) => setLocalTime(event.target.value)}
                required
                type="time"
                value={localTime}
              />
            </Field>
            {kind === "weekly" ? (
              <fieldset className="flex min-w-0 flex-col gap-1.5 text-xs text-fg-subtle">
                <legend>{t("automation.days")}</legend>
                <div className="flex flex-wrap gap-x-3 gap-y-2 pt-2">
                  {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                    <label
                      className="inline-flex items-center gap-1.5 text-xs text-fg-subtle"
                      key={day}
                    >
                      <input
                        checked={days.includes(day)}
                        onChange={(event) =>
                          setDays((current) =>
                            event.target.checked
                              ? [...current, day].sort()
                              : current.filter((entry) => entry !== day),
                          )
                        }
                        type="checkbox"
                      />
                      {t(`automation.weekday.${day}` as Parameters<typeof t>[0])}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
          </div>
        )}
        <div className="mt-2 flex justify-end gap-2">
          <button className={BUTTON_CLASS} onClick={onCancel} type="button">
            {t("automation.cancel")}
          </button>
          <button className={PRIMARY_BUTTON_CLASS} disabled={saving} type="submit">
            <IconCheck size={15} /> {t("automation.save")}
          </button>
        </div>
      </form>
    </PageFrame>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs text-fg-subtle">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="mt-1 truncate text-sm text-fg">{value}</dd>
    </div>
  );
}

function InlineError({ children }: { children: string }) {
  return (
    <p className="mb-3 rounded-md bg-danger/8 px-3 py-2 text-xs text-danger" role="alert">
      {children}
    </p>
  );
}

function workspaceName(workspaces: WorkspaceInfo[], id: string): string {
  return workspaces.find((workspace) => workspace.id === id)?.displayName ?? "—";
}

function agentName(agents: AgentInfo[], id: string | null): string {
  return id ? (agents.find((agent) => agent.id === id)?.name ?? "—") : "Praxis";
}

function scheduleDisplay(
  schedule: AutomationSchedule,
  timeZone: string,
  t: ReturnType<typeof useShellText>,
  locale: string | undefined,
) {
  if (schedule.kind === "once") {
    try {
      const date = new Date(schedule.at);
      return {
        time: date.toLocaleTimeString(locale, {
          timeZone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }),
        repeat: date.toLocaleDateString(locale, { timeZone, dateStyle: "short" }),
      };
    } catch {
      // An older installation may not know the schedule's IANA zone.
      return { time: t("automation.once"), repeat: schedule.at };
    }
  }
  const repeat =
    schedule.kind === "daily"
      ? t("automation.everyDay")
      : schedule.daysOfWeek
          .map((day) => t(`automation.weekday.${day}` as Parameters<typeof t>[0]))
          .join(", ");
  return { time: schedule.localTime, repeat };
}

function describeSchedule(schedule: AutomationSchedule, timeZone: string): string {
  if (schedule.kind === "once") return `${formatDate(schedule.at)} · ${timeZone}`;
  if (schedule.kind === "daily") return `${schedule.localTime} · ${timeZone}`;
  return `${schedule.daysOfWeek.map(weekdayShort).join(", ")} · ${schedule.localTime} · ${timeZone}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : value;
}

function toLocalInput(value: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function weekdayShort(day: number): string {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day] ?? "";
}

function statusLabel(
  status: AutomationExecution["status"],
  t: ReturnType<typeof useShellText>,
): string {
  if (
    status === "running" ||
    status === "claimed" ||
    status === "cancelling" ||
    status === "cleanup_failed"
  )
    return t("automation.status.running");
  if (status === "waiting_for_you") return t("automation.status.waiting");
  return t(`automation.status.${status}` as Parameters<typeof t>[0]);
}

function statusDot(status: AutomationExecution["status"]): string {
  if (isActive(status)) return "bg-accent";
  if (status === "failed" || status === "cleanup_failed") return "bg-danger";
  if (status === "completed") return "bg-success";
  return "bg-fg-muted/40";
}

function isActive(status: AutomationExecution["status"]): boolean {
  return ["claimed", "running", "waiting_for_you", "cancelling", "cleanup_failed"].includes(status);
}

export function automationErrorMessage(
  cause: unknown,
  t: (key: "automation.deleteActiveError") => string,
): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message.includes("Stop this automation and wait for it to finish before deleting it")) {
    return t("automation.deleteActiveError");
  }
  return message;
}
