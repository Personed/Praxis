import { IconListCheck } from "@tabler/icons-react";
import { useRef, useState } from "react";
import type {
  ReviewDeliveryResult,
  ReviewDetail,
  ReviewDetailPage,
  ReviewDetailSection,
} from "../../../../shared/review-delivery";
import { SHELL_TEXT_EN, type ShellTextKey } from "../../../../shared/shell-text";
import { type ShellTextFn, useShellText } from "../../lib/shellText";

function reviewStatus(t: ShellTextFn, status: string) {
  const key = `review.status.${status}` as ShellTextKey;
  return Object.hasOwn(SHELL_TEXT_EN, key) ? t(key) : status;
}

function ReviewDetailRow({ item, t }: { item: ReviewDetail; t: ShellTextFn }) {
  if (item.kind === "attempt") {
    return (
      <li className="break-words text-fg-subtle">
        <span>{t("review.attempt", { sequence: item.sequence })}</span>
        {" · "}
        <span>{reviewStatus(t, item.status)}</span>
        {item.retryOfAttemptId ? (
          <p className="font-mono text-fg-muted">
            {t("review.retryOf", { id: item.retryOfAttemptId })}
          </p>
        ) : null}
      </li>
    );
  }
  return (
    <li className="min-w-0 break-words">
      <p className="font-medium text-fg">{item.title}</p>
      <p className="text-fg-muted">
        {reviewStatus(t, item.status)}
        {" · "}
        {reviewStatus(t, item.kind === "finding" ? item.severity : item.phase)}
      </p>
      {item.kind === "finding" ? (
        <>
          <p className="mt-1 font-mono text-fg-muted">
            {item.locations
              .map(
                ({ path, startLine, endLine }) =>
                  `${path}:${startLine}${endLine > startLine ? `–${endLine}` : ""}`,
              )
              .join(", ")}
          </p>
          <dl className="mt-1.5 space-y-1 text-fg-subtle">
            <div>
              <dt className="font-medium">{t("review.expected")}</dt>
              <dd>{item.expected}</dd>
            </div>
            <div>
              <dt className="font-medium">{t("review.observed")}</dt>
              <dd>{item.observed}</dd>
            </div>
            <div>
              <dt className="font-medium">{t("review.impact")}</dt>
              <dd>{item.impact}</dd>
            </div>
          </dl>
        </>
      ) : (
        <>
          {item.assertion ? <p className="mt-1 text-fg-subtle">{item.assertion}</p> : null}
          <p className="mt-1 font-mono text-fg-muted" title={t("review.snapshot")}>
            {item.testedSnapshotId}
          </p>
          <p className="font-mono text-fg-muted" title={t("review.attempts")}>
            {item.attemptId}
          </p>
        </>
      )}
    </li>
  );
}

function ReviewDetails({
  result: { runId, resultId, originSessionId, originAgentRunId },
  section,
  t,
}: {
  result: ReviewDeliveryResult;
  section: ReviewDetailSection;
  t: ShellTextFn;
}) {
  const [page, setPage] = useState<ReviewDetailPage>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);

  async function load() {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const cursor = page?.nextCursor;
      const next = await window.modus.agent.reviewResultDetails({
        runId,
        resultId,
        originSessionId,
        originAgentRunId,
        section,
        ...(cursor ? { cursor } : {}),
      });
      setPage({ items: [...(page?.items ?? []), ...next.items], nextCursor: next.nextCursor });
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  return (
    <details
      className="border-hairline border-t py-2"
      onToggle={(event) => {
        if (event.currentTarget.open && !page && !failed) void load();
      }}
    >
      <summary className="cursor-pointer rounded-sm font-medium text-fg-subtle text-xs focus-visible:outline-2 focus-visible:outline-focus-ring">
        {t(`review.${section}`)}
      </summary>
      {page?.items.length ? (
        <ul className="mt-2 space-y-3 text-xs">
          {page.items.map((item) => (
            <ReviewDetailRow item={item} key={item.id} t={t} />
          ))}
        </ul>
      ) : null}
      {page && !page.items.length ? (
        <p className="mt-2 text-fg-muted text-xs">{t("review.empty")}</p>
      ) : null}
      {loading ? (
        <p className="mt-2 text-fg-muted text-xs" role="status">
          {t("review.loading")}
        </p>
      ) : null}
      {failed ? (
        <p className="mt-2 text-danger text-xs" role="status">
          {t("review.loadFailed")}
        </p>
      ) : null}
      {failed || page?.nextCursor ? (
        <button
          className="mt-2 rounded-md bg-hover px-2 py-1 font-medium text-fg-subtle text-xs hover:bg-active focus-visible:outline-2 focus-visible:outline-focus-ring"
          disabled={loading}
          onClick={() => void load()}
          type="button"
        >
          {t(failed ? "shell.activity.retry" : "review.more")}
        </button>
      ) : null}
    </details>
  );
}

export function ReviewResultCard({ result }: { result: ReviewDeliveryResult }) {
  const t = useShellText();
  return (
    <article className="min-w-0 rounded-xl border border-composer-border bg-elevated px-3 pt-3 pb-1.5">
      <header className="flex flex-wrap items-center gap-2">
        <IconListCheck aria-hidden className="shrink-0 text-fg-muted" size={17} />
        <h3 className="font-medium text-fg text-sm">{t("review.result")}</h3>
        <span
          className={
            result.executionStatus === "failed" ? "text-danger text-xs" : "text-fg-muted text-xs"
          }
        >
          {reviewStatus(t, result.executionStatus)}
        </span>
      </header>
      <p className="mt-2 whitespace-pre-wrap break-words text-fg-subtle text-sm">
        {result.summary}
      </p>
      <dl className="mt-3 mb-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
        {(
          [
            ["review.verdict", result.reviewVerdict],
            ["review.coverage", result.coverageStatus],
            ["review.tests", result.testVerdict],
            ["review.evidence", result.evidenceStatus],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-fg-muted">{t(label)}</dt>
            <dd className="text-fg">{reviewStatus(t, value)}</dd>
          </div>
        ))}
        {result.sourceSnapshotId ? (
          <div className="col-span-2 min-w-0">
            <dt className="text-fg-muted">{t("review.snapshot")}</dt>
            <dd className="break-all font-mono text-fg-subtle">{result.sourceSnapshotId}</dd>
          </div>
        ) : null}
      </dl>
      {result.sourceSnapshotId ? (
        <>
          <ReviewDetails result={result} section="findings" t={t} />
          <ReviewDetails result={result} section="tests" t={t} />
          <ReviewDetails result={result} section="attempts" t={t} />
        </>
      ) : null}
      {result.artifactRefs.length ? (
        <details className="border-hairline border-t py-2">
          <summary className="cursor-pointer rounded-sm font-medium text-fg-subtle text-xs focus-visible:outline-2 focus-visible:outline-focus-ring">
            {t("review.importedArtifacts")}
          </summary>
          <ul className="mt-2 space-y-1 text-fg-muted text-xs">
            {result.artifactRefs.map((artifact) => (
              <li className="break-words" key={artifact.artifactId}>
                {reviewStatus(t, artifact.kind)}
                {" · "}
                {reviewStatus(t, artifact.completeness)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}
