import { IconChecklist, IconGitBranch, IconTestPipe } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent, PlanRef, WorkingChangeStats } from "../../../../shared/contracts";
import { usePortuguese } from "../../lib/uiLocale";
import { type ContextModule, ContextModules } from "./ContextModules";
import { type RunContext, runContext } from "./runContext";

const link =
  "rounded-md bg-chip px-2 py-1 font-medium text-fg hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus-ring";
type OpenFile = (path: string, line?: number) => void;

async function matchesWorkspace(run: RunContext, sessionId: string, path: string) {
  if (run.revision) {
    return (
      (await window.modus.agent.runWorkspaceRevision({ sessionId, runId: run.runId })) ===
      run.revision
    );
  }
  // Older turns have no source fingerprint. Treat cumulative session stats
  // only as a conservative path / count check, never as verified evidence.
  const expected = run.changes?.files.find((file) => file.path === path);
  const stats: WorkingChangeStats = await window.modus.diff.sessionStats(sessionId);
  const current = stats.files.find((file) => file.path === path);
  return (
    expected &&
    current &&
    !current.binary &&
    expected.added === current.added &&
    expected.removed === current.removed
  );
}

function TestLocation({
  run,
  sessionId,
  onOpenFile,
}: {
  run: RunContext;
  sessionId: string;
  onOpenFile: OpenFile;
}) {
  const pt = usePortuguese();
  const [stale, setStale] = useState(false);
  const [checking, setChecking] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const location = run.tests?.location;
  if (!location) return null;
  const { path, line } = location;
  async function reveal() {
    setChecking(true);
    try {
      const current = await matchesWorkspace(run, sessionId, path);
      if (!mounted.current) return;
      if (!current) {
        setStale(true);
        return;
      }
      onOpenFile(path, line);
    } catch {
      if (mounted.current) setStale(true);
    } finally {
      if (mounted.current) setChecking(false);
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button
        type="button"
        className={`${link} min-w-0 truncate font-mono disabled:opacity-60`}
        disabled={checking || stale}
        onClick={() => void reveal()}
        title={path}
      >
        {path}:{line}
      </button>
      {stale ? (
        <span role="status" className="text-fg-muted">
          {pt
            ? "Não foi possível confirmar a versão do arquivo."
            : "Could not confirm the file version."}
        </span>
      ) : null}
    </div>
  );
}

export function RunModules({
  events,
  scope,
  sessionId,
  layout,
  plan,
  onOpenFile,
  onOpenPlan,
  onReview,
}: {
  events: readonly { event: AgentEvent }[];
  scope: string;
  sessionId: string;
  layout?: unknown;
  plan: PlanRef | undefined;
  onOpenFile: OpenFile | undefined;
  onOpenPlan: ((plan: PlanRef) => void) | undefined;
  onReview: () => void;
}) {
  const pt = usePortuguese();
  const run = useMemo(() => runContext(events, sessionId), [events, sessionId]);
  if (!run) return null;
  const items: ContextModule<"chat">[] = [];
  const { tests, changes } = run;
  if (tests) {
    items.push({
      id: "tests",
      title: pt ? "Resultado dos testes" : "Test results",
      icon: <IconTestPipe size={16} />,
      source: pt ? "Saída do último teste reconhecido" : "Last recognized test output",
      body: (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 tabular-nums">
          {tests.passed !== undefined ? (
            <span className="text-success">
              {tests.passed} {pt ? "com sucesso" : "passed"}
            </span>
          ) : null}
          {tests.failed ? (
            <span className="text-danger">
              {tests.failed} {pt ? "com falha" : "failed"}
            </span>
          ) : null}
          {onOpenFile && tests.location ? (
            <TestLocation
              key={JSON.stringify([sessionId, run.runId, tests.location, run.revision])}
              run={run}
              sessionId={sessionId}
              onOpenFile={onOpenFile}
            />
          ) : null}
        </div>
      ),
    });
  }
  if (changes && changes.fileCount > 0) {
    items.push({
      id: "changes",
      title: pt ? "Alterações da execução" : "Run changes",
      icon: <IconGitBranch size={16} />,
      source: pt
        ? "Última execução · o Git mostra o estado atual"
        : "Last run · Git shows the current state",
      body: (
        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <span>
            {changes.fileCount}{" "}
            {pt
              ? changes.fileCount === 1
                ? "arquivo"
                : "arquivos"
              : changes.fileCount === 1
                ? "file"
                : "files"}
          </span>
          <span className="text-success">+{changes.added}</span>
          <span className="text-danger">−{changes.removed}</span>
          <button type="button" className={`${link} ml-auto`} onClick={onReview}>
            {pt ? "Revisar no Git" : "Review in Git"}
          </button>
        </div>
      ),
    });
  }
  if (
    plan?.sessionId === sessionId &&
    plan.workspaceId === scope &&
    onOpenPlan &&
    plan.todos.some((todo) => todo.status === "pending")
  ) {
    items.push({
      id: "plan",
      title: pt ? "Próxima tarefa" : "Next task",
      icon: <IconChecklist size={16} />,
      source: plan.title,
      body: (
        <button
          className="block w-full truncate rounded-md text-left hover:underline"
          type="button"
          onClick={() => onOpenPlan(plan)}
        >
          {plan.todos.find((todo) => todo.status === "pending")?.content}
        </button>
      ),
    });
  }
  if (!items.length) return null;
  return <ContextModules surface="chat" scope={scope} items={items} layout={layout} />;
}
