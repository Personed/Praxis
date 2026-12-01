import {
  IconChevronDown,
  IconCornerUpLeft,
  IconFile,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { cn } from "../../lib/cn";
import { useShellText } from "../../lib/shellText";
import type { ThreadSummaryFile, ThreadSummaryPoint } from "./thread-summary-model";

export type ThreadSummaryStatus = "loading" | "streaming" | "done" | "error";

export type ThreadSummaryProps = {
  summary: ThreadSummaryPoint[];
  decisions?: ThreadSummaryPoint[];
  questions?: ThreadSummaryPoint[];
  files?: ThreadSummaryFile[];
  status?: ThreadSummaryStatus;
  loadingText?: string;
  errorText?: string;
  newMessages?: number;
  onJump?(messageId: string): void;
  onRetry?(): void;
  onRegenerate?(): void;
  onDismiss?(): void;
  className?: string;
};

function PointRow({
  point,
  onJump,
}: {
  point: ThreadSummaryPoint;
  onJump?: ((messageId: string) => void) | undefined;
}) {
  const t = useShellText();
  return (
    <li className="flex min-w-0 items-start gap-2 text-sm text-fg">
      <span aria-hidden className="mt-[0.55rem] size-1 shrink-0 rounded-full bg-accent" />
      <span className="min-w-0 flex-1 leading-6">{point.text}</span>
      {point.messageId && onJump ? (
        <button
          aria-label={t("threadSummary.jump")}
          className="mt-0.5 rounded-md p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35"
          onClick={() => onJump(point.messageId as string)}
          title={t("threadSummary.jump")}
          type="button"
        >
          <IconCornerUpLeft aria-hidden size={14} stroke={1.7} />
        </button>
      ) : null}
    </li>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h4 className="mb-1 text-2xs font-medium tracking-wide text-fg-muted uppercase">{title}</h4>
      {children}
    </section>
  );
}

/** Compact turn recap adapted to the Praxis conversation surface (Paper/Graphite/Coral). */
export function ThreadSummary({
  summary,
  decisions = [],
  questions = [],
  files = [],
  status = "done",
  loadingText = "Summarizing turn…",
  errorText = "Couldn't summarize this turn.",
  newMessages = 0,
  onJump,
  onRetry,
  onRegenerate,
  onDismiss,
  className,
}: ThreadSummaryProps) {
  const t = useShellText();
  const [collapsed, setCollapsed] = useState(false);
  const loading = status === "loading" || status === "streaming";
  const errored = status === "error";
  const visibleSummary = collapsed ? summary.slice(0, 1) : summary;

  return (
    <article
      aria-live={loading ? "polite" : undefined}
      className={cn(
        "thread-summary overflow-hidden rounded-xl border border-hairline bg-elevated/85 shadow-sm",
        className,
      )}
      data-testid="thread-summary"
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-hairline px-3 py-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-accent" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-fg">
          {t("threadSummary.title")}
        </h3>
        {newMessages > 0 ? (
          <span className="rounded-full bg-chip-faint px-2 py-0.5 text-2xs text-fg-muted">
            {newMessages} new
          </span>
        ) : null}
        {onRegenerate ? (
          <button
            aria-label={t("threadSummary.regenerate")}
            className="rounded-md p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35"
            onClick={onRegenerate}
            title={t("threadSummary.regenerate")}
            type="button"
          >
            <IconRefresh aria-hidden size={15} stroke={1.7} />
          </button>
        ) : null}
        <button
          aria-expanded={!collapsed}
          aria-label={collapsed ? t("threadSummary.expand") : t("threadSummary.collapse")}
          className="rounded-md p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35"
          onClick={() => setCollapsed((value) => !value)}
          type="button"
        >
          <IconChevronDown
            aria-hidden
            className={cn(
              "transition-transform duration-200 motion-reduce:transition-none",
              collapsed && "-rotate-90",
            )}
            size={15}
            stroke={1.7}
          />
        </button>
        {onDismiss ? (
          <button
            aria-label={t("threadSummary.dismiss")}
            className="rounded-md p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35"
            onClick={onDismiss}
            type="button"
          >
            <IconX aria-hidden size={15} stroke={1.7} />
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="px-3 py-3 text-sm text-fg-muted" role="status">
          {loadingText}
        </div>
      ) : errored ? (
        <div className="flex items-center gap-2 px-3 py-3 text-sm text-danger">
          <span className="min-w-0 flex-1">{errorText}</span>
          {onRetry ? (
            <button
              className="rounded-md border border-hairline px-2 py-1 text-xs text-fg hover:bg-hover"
              onClick={onRetry}
              type="button"
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3 px-3 py-3">
          <Section title={t("threadSummary.summary")}>
            <ul className="space-y-1">
              {visibleSummary.map((point) => (
                <PointRow key={point.id} onJump={onJump} point={point} />
              ))}
            </ul>
          </Section>
          {!collapsed && decisions.length > 0 ? (
            <Section title={t("threadSummary.decisions")}>
              <ul className="space-y-1">
                {decisions.map((point) => (
                  <PointRow key={point.id} onJump={onJump} point={point} />
                ))}
              </ul>
            </Section>
          ) : null}
          {!collapsed && questions.length > 0 ? (
            <Section title={t("threadSummary.questions")}>
              <ul className="space-y-1">
                {questions.map((point) => (
                  <PointRow key={point.id} onJump={onJump} point={point} />
                ))}
              </ul>
            </Section>
          ) : null}
          {!collapsed && files.length > 0 ? (
            <Section title={t("threadSummary.files")}>
              <ul className="space-y-1">
                {files.map((file) => (
                  <li
                    className="flex min-w-0 items-center gap-2 text-xs text-fg-muted"
                    key={`${file.status}:${file.path}`}
                  >
                    <IconFile aria-hidden className="shrink-0" size={13} stroke={1.7} />
                    <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                    <span className="shrink-0 rounded-full bg-chip-faint px-1.5 py-0.5 text-2xs">
                      {file.status}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      )}
    </article>
  );
}
