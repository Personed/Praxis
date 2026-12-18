import { useEffect, useState } from "react";
import type {
  ReviewDeliveryResult,
  ReviewInspection,
  ReviewInspectionRequest,
} from "../../../../shared/review-delivery";
import { useUiLocale } from "../../lib/uiLocale";

const labels = {
  pending: ["Pending", "Pendente"],
  no_defects_confirmed: ["No confirmed defects", "Nenhum defeito confirmado"],
  defects_confirmed: ["Confirmed defects", "Defeitos confirmados"],
  hypotheses_only: ["Hypotheses only", "Apenas hipóteses"],
  inconclusive: ["Inconclusive", "Inconclusiva"],
  partial: ["Partial", "Parcial"],
  complete: ["Complete", "Completa"],
  planned: ["Planned", "Planejada"],
  incomplete: ["Incomplete", "Incompleta"],
  blocked: ["Blocked", "Bloqueada"],
  not_run: ["Not run", "Não executados"],
  running: ["Running", "Em andamento"],
  passed: ["Passed", "Aprovados"],
  failed: ["Failed", "Falha"],
  infrastructure_failed: ["Infrastructure failure", "Falha na infraestrutura"],
  quota_exceeded: ["Import quota exceeded", "Cota de importação excedida"],
  transfer_interrupted: ["Transfer interrupted", "Transferência interrompida"],
  integrity_mismatch: ["Integrity mismatch", "Falha de integridade"],
} as const;

/** Only inspect an expanded result. Never infer test execution from runtime readiness. */
export function ReviewDetails({ result }: { result: ReviewDeliveryResult }) {
  const lang = useUiLocale()?.toLowerCase().startsWith("pt") ? 1 : 0;
  const t = (en: string, pt: string) => (lang ? pt : en);
  const [request, setRequest] = useState<ReviewInspectionRequest>();
  const [info, setInfo] = useState<ReviewInspection | null>();
  const { runId, resultId, originSessionId, originAgentRunId } = result;
  const refresh = () => setRequest({ runId, resultId, originSessionId, originAgentRunId });
  useEffect(() => {
    if (!request) return;
    let active = true;
    setInfo(undefined);
    void window.modus.review.inspectResult(request).then(
      (value: ReviewInspection) => {
        if (active) setInfo(value);
      },
      () => {
        if (active) setInfo(null);
      },
    );
    return () => {
      active = false;
    };
  }, [request]);

  const state = info?.runtime;
  return (
    <details
      className="mt-1 text-xs [overflow-wrap:anywhere]"
      onToggle={(e) => (e.currentTarget.open ? refresh() : setRequest(undefined))}
    >
      <summary className="cursor-pointer text-fg-muted hover:text-fg">
        {labels[result.reviewVerdict][lang]} · {t("Tests", "Testes")} —{" "}
        {labels[result.testVerdict][lang]}
      </summary>
      {request && (
        <div className="mt-2 flex flex-col gap-1.5">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            <dt>{t("Coverage", "Cobertura")}</dt>
            <dd>{labels[result.coverageStatus][lang]}</dd>
            <dt>{t("Evidence", "Evidências")}</dt>
            <dd>{labels[result.evidenceStatus][lang]}</dd>
            <dt>{t("Snapshot", "Revisão do código")}</dt>
            <dd>
              <code>{result.sourceSnapshotId ?? t("Unavailable", "Indisponível")}</code>
            </dd>
            <dt>{t("Review ID", "ID da revisão")}</dt>
            <dd>
              <code>{runId}</code>
            </dd>
            {info?.reason && (
              <>
                <dt>{t("Reason", "Motivo")}</dt>
                <dd>
                  <code>{info.reason}</code>
                </dd>
              </>
            )}
          </dl>
          {info === undefined && <span>{t("Checking records…", "Consultando registros…")}</span>}
          {info === null && (
            <span role="alert">
              {t("Review records unavailable.", "Registros da revisão indisponíveis.")}
            </span>
          )}
          {state && (
            <div>
              {state.prepared
                ? t("Kiri prepared", "Kiri preparado")
                : t("Kiri preparation unconfirmed", "Preparação do Kiri sem confirmação")}
              {state.localFallback && <span> · {t("Local analysis", "Análise local")}</span>}
              <span
                className={state.release === "confirmed" ? "" : "text-(--color-dialog-warning)"}
              >
                {" "}
                ·{" "}
                {state.release === "confirmed"
                  ? t("Release confirmed", "Liberação confirmada")
                  : state.release === "pending"
                    ? t("Release pending", "Liberação pendente")
                    : t("Release unknown", "Liberação incerta")}
              </span>
            </div>
          )}
          {info && (
            <div>
              {info.commands.length > 0 && (
                <div>{t("Commands across attempts", "Comandos das tentativas")}</div>
              )}
              {info.commands.map((cmd) => (
                <div key={cmd.sequence}>
                  <code>
                    {cmd.attemptId} · {cmd.tool} · {cmd.state}{" "}
                    {cmd.exitCode !== null && `(${cmd.exitCode})`}
                  </code>
                </div>
              ))}
              {!info.tests.length && (
                <div>
                  {t("No individual test records.", "Sem registros individuais de testes.")}
                </div>
              )}
              {info.tests.map((test) => (
                <div key={test.sequence}>
                  <code>
                    {test.framework} · {test.origin} · {test.phase} · {test.status} · {test.testId}{" "}
                    · {test.snapshot}
                  </code>
                </div>
              ))}
              {info.truncated && (
                <div>
                  {t(
                    "Showing the first 32 entries per category.",
                    "Exibindo os primeiros 32 registros por categoria.",
                  )}
                </div>
              )}
            </div>
          )}
          {result.artifactRefs.slice(0, 32).map((ref) => {
            const meta = info?.artifacts.find((a) => a.id === ref.artifactId);
            return (
              <details key={ref.artifactId}>
                <summary className="cursor-pointer">
                  {ref.kind} · {labels[ref.completeness][lang]}
                </summary>
                <code className="block">{ref.artifactId}</code>
                {meta && (
                  <code className="block">
                    {t("Recorded SHA-256", "SHA-256 registrado")} · {meta.sha256} · {meta.bytes} B
                  </code>
                )}
              </details>
            );
          })}
          {result.artifactImportFailures?.slice(0, 32).map((f) => (
            <div key={f.artifactId} className="text-danger">
              {labels[f.reasonCode][lang]} · {f.artifactId}
            </div>
          ))}
          {info !== undefined && (
            <button
              type="button"
              className="self-start text-fg-muted hover:text-fg"
              onClick={refresh}
            >
              {t("Refresh records", "Atualizar registros")}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
