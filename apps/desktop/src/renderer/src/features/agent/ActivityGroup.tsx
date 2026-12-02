/** biome-ignore-all lint/suspicious/noArrayIndexKey: Ordered streaming thought fragments have no stable ids. */
import {
  IconAlertCircle,
  IconBrain,
  IconCircleCheck,
  IconHourglass,
  IconInfoCircle,
} from "@tabler/icons-react";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentInfo, ModelInfo, PlanRef } from "../../../../shared/contracts";
import { getToolUiMeta, type ToolSummaryMeta, toolRenderKind } from "../../../../shared/tools";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../../components/ui/trace";
import { WorkingText } from "../../components/ui/WorkingText";
import { cn } from "../../lib/cn";
import { MessageBlock } from "./MessageBlock";
import { SubagentRow } from "./SubagentRow";
import { subagentActivityLabel } from "./subagentUi";
import type {
  CompactionBlockItem,
  GroupedWorkActivityItem,
  RunBlockItem,
  WorkActivityItem,
  WorkFoldItem,
} from "./Timeline";
import { TodosCard } from "./TodosCard";
import { ToolCard } from "./ToolCard";

export function formatElapsed(end: number, start: number): string {
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

/** Single-line tool-style compaction status (WorkingText while running). */
export function CompactionRow({ status, detail }: Pick<CompactionBlockItem, "status" | "detail">) {
  const running = status === "running";
  const danger = status === "aborted" || status === "error";
  const label = running ? "Compacting context" : (detail ?? "Context compacted");
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      {running ? (
        <WorkingText className="shrink-0 font-medium">{label}</WorkingText>
      ) : (
        <span className={cn("shrink-0 font-medium", danger ? "text-danger" : "text-fg-subtle")}>
          {label}
        </span>
      )}
    </div>
  );
}

function toolTarget(item: Extract<WorkActivityItem, { type: "tool" }>): string | undefined {
  const key = getToolUiMeta(item.name)?.primaryArgKey;
  if (!key || !item.args || typeof item.args !== "object" || Array.isArray(item.args))
    return undefined;
  const value = (item.args as Record<string, unknown>)[key];
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : undefined;
}

const thoughtText = (text: string) => text.trim().replace(/\s+/g, " ");

function isActivityActive(item: GroupedWorkActivityItem): boolean {
  if (item.type === "thought") return item.streaming === true;
  if (item.type === "tool") return item.isComplete !== true && item.isError !== true;
  return item.status === "running";
}

function activeActivityLabel(item: GroupedWorkActivityItem): string {
  if (item.type === "thought") {
    const preview = thoughtText(item.text);
    return preview ? `Thinking · ${preview}` : "Thinking";
  }
  if (item.type === "compaction") return "Compacting context";
  const meta = getToolUiMeta(item.name);
  const target = toolTarget(item);
  return `${meta?.activeVerb ?? meta?.verb ?? "Running"}${target ? ` ${target}` : ""}`;
}

function settledActivityLabel(items: GroupedWorkActivityItem[]): string {
  const buckets = new Map<string, ToolSummaryMeta & { keys: Set<string> }>();
  let unspecifiedTools = 0;
  for (const item of items) {
    if (item.type !== "tool") continue;
    const summary = getToolUiMeta(item.name)?.summary;
    if (!summary) {
      unspecifiedTools += 1;
      continue;
    }
    const bucketKey = `${summary.verb}\0${summary.noun.one}\0${summary.noun.other}`;
    const bucket = buckets.get(bucketKey) ?? { ...summary, keys: new Set<string>() };
    bucket.keys.add(summary.countBy === "target" ? (toolTarget(item) ?? item.id) : item.id);
    buckets.set(bucketKey, bucket);
  }
  const parts = Array.from(buckets.values(), ({ verb, noun, keys }) => {
    const count = keys.size;
    return `${verb} ${count} ${count === 1 ? noun.one : noun.other}`;
  });
  if (unspecifiedTools > 0) {
    parts.push(`used ${unspecifiedTools} ${unspecifiedTools === 1 ? "tool" : "tools"}`);
  }
  const thought = items.findLast((item) => item.type === "thought" && item.text.trim());
  const label =
    parts.join(", ") ||
    (thought?.type === "thought" ? `Thought · ${thoughtText(thought.text)}` : "Completed activity");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function workActivityPresentation(items: GroupedWorkActivityItem[]) {
  const activeItem = items.findLast(isActivityActive);
  const danger = items.some((item) =>
    item.type === "tool"
      ? item.isError === true
      : item.type === "compaction" && item.status === "error",
  );
  const label = activeItem ? activeActivityLabel(activeItem) : settledActivityLabel(items);
  return {
    label: danger && !activeItem ? `Failed: ${label}` : label,
    active: !!activeItem,
    streamCounts: workActivityStreamCounts(items),
  };
}

const FILE_TOOLS = new Set(["read", "edit", "write"]);
const SEARCH_TOOLS = new Set(["grep", "find", "web_search"]);

/**
 * Live counts shown next to a streaming group's label (ported from Agent
 * Elements' tool-group): distinct files touched and searches run so far,
 * e.g. "2 files, 1 search". Empty when the group has neither.
 */
export function workActivityStreamCounts(items: GroupedWorkActivityItem[]): string {
  const files = new Set<string>();
  let searches = 0;
  for (const item of items) {
    if (item.type !== "tool") continue;
    if (FILE_TOOLS.has(item.name)) files.add(toolTarget(item) ?? item.id);
    else if (SEARCH_TOOLS.has(item.name)) searches += 1;
  }
  const parts: string[] = [];
  if (files.size > 0) parts.push(`${files.size} ${files.size === 1 ? "file" : "files"}`);
  if (searches > 0) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
  return parts.join(", ");
}

/**
 * Short, verb-only phase label for the fold header while the turn runs.
 *
 * Derived purely from real activity events (no timer, no fabricated phases):
 * only the *running* item yields a label, so settled work never leaves a stale
 * phase on screen. Detail (tool targets, thought text) stays in the expandable
 * trace, so the header never echoes the trace.
 */
function phaseLabelForItem(item: WorkFoldItem): string | undefined {
  switch (item.type) {
    case "thought":
      return item.streaming ? "Thinking" : undefined;
    case "tool": {
      if (item.isComplete === true || item.isError === true) {
        return undefined;
      }
      // Active state must read present-tense and short. Builtins supply
      // `activeVerb`; MCP tools only carry the raw server name as their `verb`
      // (arbitrary length) and `wait`'s verb is past tense — both fall back to
      // a neutral label instead of echoing the tool's completed-state verb.
      return getToolUiMeta(item.name)?.activeVerb ?? "Working";
    }
    case "compaction":
      return item.status === "running" ? "Compacting context" : undefined;
    case "todos":
      return item.updating ? "Updating to-dos" : undefined;
    case "subagent":
      return item.status === "running" || item.status === "blocked"
        ? "Waiting on subagent"
        : undefined;
    case "message":
      return item.role === "assistant" && item.streaming ? "Writing" : undefined;
    case "work-activity-group":
      for (let i = item.items.length - 1; i >= 0; i -= 1) {
        const activity = item.items[i];
        if (!activity) continue;
        const label = phaseLabelForItem(activity);
        if (label) return label;
      }
      return undefined;
    default:
      return undefined;
  }
}

/** Current real phase for a turn's fold, or undefined when nothing is running. */
export function workFoldPhaseLabel(items: WorkFoldItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item) continue;
    const label = phaseLabelForItem(item);
    if (label) return label;
  }
  return undefined;
}

export function WorkActivityRow({
  item,
  models,
  cwd,
  onOpenFile,
  onOpenSubagent,
  onOpenPlan,
}: {
  item: WorkActivityItem;
  models?: ModelInfo[];
  /** Session cwd: search result rows resolve and contain their paths in it. */
  cwd?: string | undefined;
  onOpenFile?(path: string, line?: number): void;
  onOpenSubagent?(childSessionId: string): void;
  onOpenPlan?(plan: PlanRef): void;
}) {
  if (item.type === "thought") {
    return <ReasoningStep item={item} running={item.streaming === true} />;
  }
  if (item.type === "todos") return <TodosCard {...item} />;
  if (item.type === "subagent") {
    return (
      <SubagentRow
        {...item}
        activityLabel={subagentActivityLabel(item.status, item.activity)}
        modelId={item.model}
        models={models}
        onClick={() => onOpenSubagent?.(item.childSessionId)}
      />
    );
  }
  if (item.type === "compaction") return <CompactionRow {...item} />;
  return (
    <ToolCard
      {...item}
      {...(cwd ? { cwd } : {})}
      {...(onOpenFile ? { onOpenFile } : {})}
      {...(item.plan && onOpenPlan ? { onOpenPlan, plan: item.plan } : {})}
    />
  );
}

const THOUGHT_MAX_HEIGHT = 184;
const THOUGHT_FADE = 18;

function thoughtLines(text: string): string[] {
  return text
    .trim()
    .split(/\n+|(?<=[.!?])\s+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function thoughtInline(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code className="rounded-sm bg-hover px-1 py-0.5 font-mono text-[0.92em]" key={index}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong className="font-medium text-fg" key={index}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

function thoughtMask({
  capped,
  scrollable,
  showTopFade,
  showBottomFade,
}: {
  capped: boolean;
  scrollable: boolean;
  showTopFade: boolean;
  showBottomFade: boolean;
}): string {
  if (!capped) return "none";
  if (!scrollable) {
    return `linear-gradient(to bottom, transparent 0, #000 0, #000 calc(100% - ${THOUGHT_FADE}px), transparent 100%)`;
  }
  if (!showTopFade && !showBottomFade) return "none";
  return `linear-gradient(to bottom, ${showTopFade ? "transparent" : "#000"} 0, #000 ${
    showTopFade ? `${THOUGHT_FADE}px` : "0"
  }, #000 ${showBottomFade ? `calc(100% - ${THOUGHT_FADE}px)` : "100%"}, ${
    showBottomFade ? "transparent" : "#000"
  } 100%)`;
}

/**
 * Thought treatment adapted from the supplied React trace component to the
 * existing Praxis Trace rail. Streaming content is authoritative: lines appear
 * as real reasoning deltas arrive rather than on fabricated demo timers.
 */
function ReasoningStep({
  item,
  running,
}: {
  item: Extract<WorkActivityItem, { type: "thought" }>;
  running: boolean;
}) {
  const [openOverride, setOpenOverride] = useState<boolean>();
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [scrollEdges, setScrollEdges] = useState({ top: false, bottom: false });
  const lines = useMemo(() => thoughtLines(item.text), [item.text]);
  const open = openOverride ?? running;

  const updateScrollEdges = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    const remaining = element.scrollHeight - element.clientHeight - element.scrollTop;
    const top = element.scrollTop > 1;
    const bottom = remaining > 1;
    setScrollEdges((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom },
    );
  }, []);

  useEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    const measure = () => setContentHeight(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!running) return;
    const startedAt = item.startedAt ?? Date.now();
    const tick = () => setLiveSeconds(Math.max(0, (Date.now() - startedAt) / 1000));
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [item.startedAt, running]);

  const settledSeconds =
    item.startedAt !== undefined && item.completedAt !== undefined
      ? Math.max(0, (item.completedAt - item.startedAt) / 1000)
      : liveSeconds;
  const shownSeconds = running ? liveSeconds : settledSeconds;
  const line = (
    <TraceLine status={running ? "running" : undefined}>
      <TraceIcon>
        <IconBrain />
      </TraceIcon>
      <TraceTitle>{running ? <WorkingText>Thinking</WorkingText> : "Thought process"}</TraceTitle>
      {item.text.trim() ? <TraceDescription>{shownSeconds.toFixed(1)}s</TraceDescription> : null}
    </TraceLine>
  );
  const capped = contentHeight > THOUGHT_MAX_HEIGHT;
  const scrollable = !running && open;
  const translate = scrollable ? 0 : capped ? THOUGHT_MAX_HEIGHT - THOUGHT_FADE - contentHeight : 0;
  const mask = thoughtMask({
    capped,
    scrollable,
    showTopFade: scrollEdges.top,
    showBottomFade: scrollEdges.bottom,
  });

  useEffect(() => {
    if (!scrollable) return;
    let frame = 0;
    let nestedFrame = 0;
    let timer = 0;
    const pinToTail = () => {
      const element = viewportRef.current;
      if (!element) return;
      element.scrollTop = element.scrollHeight;
      updateScrollEdges();
    };
    pinToTail();
    frame = requestAnimationFrame(() => {
      pinToTail();
      nestedFrame = requestAnimationFrame(pinToTail);
      timer = window.setTimeout(pinToTail, 350);
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nestedFrame);
      window.clearTimeout(timer);
    };
  }, [scrollable, updateScrollEdges]);

  if (lines.length === 0) return running ? line : null;

  return (
    <TraceCollapsible open={open} onOpenChange={setOpenOverride}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent keepMounted className="py-1">
        <div
          ref={viewportRef}
          data-slot="thought-viewport"
          onScroll={updateScrollEdges}
          className={cn(
            "overflow-hidden pr-1",
            scrollable && "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
          style={{
            height: capped ? THOUGHT_MAX_HEIGHT : undefined,
            WebkitMaskImage: mask,
            maskImage: mask,
          }}
        >
          <div
            ref={contentRef}
            data-slot="thought-content"
            className={cn(
              "flex flex-col gap-1",
              !scrollable &&
                "transition-transform duration-(--motion-duration-base) will-change-transform",
            )}
            style={{ transform: `translateY(${translate}px)` }}
          >
            {lines.map((text, index) => (
              <p
                className="m-0 text-[12.5px] leading-5 text-pretty text-fg-muted"
                key={`${index}:${text.length}`}
                style={{
                  animation:
                    "agent-thought-line var(--motion-duration-emphasized) var(--motion-ease-standard) both",
                }}
              >
                {thoughtInline(text)}
              </p>
            ))}
          </div>
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

type FoldItem = Exclude<WorkFoldItem, { type: "work-activity-group" }>;
type TraceStep = Exclude<FoldItem, { type: "message" } | { type: "thought" }>;
type TraceActivity = Exclude<GroupedWorkActivityItem, { type: "thought" }>;
type TracePart =
  | { kind: "inline"; item: FoldItem }
  | { kind: "steps"; id: string; items: TraceStep[] };

function traceParts(items: WorkFoldItem[]): TracePart[] {
  const parts: TracePart[] = [];
  for (const item of items.flatMap((item) =>
    item.type === "work-activity-group" ? item.items : [item],
  )) {
    if (item.type === "thought" && !item.text.trim() && !item.streaming) continue;
    // A thought is a sibling timeline item. It intentionally splits adjacent
    // work groups so tool order stays chronological instead of hiding reasoning
    // inside a nested execution fold.
    if (
      item.type === "message" ||
      item.type === "thought" ||
      (item.type === "tool" &&
        (getToolUiMeta(item.name)?.groupInTimeline === false ||
          (!item.isError && toolRenderKind(item.name) === "visual")))
    ) {
      parts.push({ kind: "inline", item });
      continue;
    }
    const last = parts.at(-1);
    if (last?.kind === "steps") last.items.push(item);
    else parts.push({ kind: "steps", id: item.id, items: [item] });
  }
  return parts;
}

function TraceSummary({
  items,
  running,
  outcome,
  renderStep,
}: {
  items: TraceStep[];
  running: boolean;
  outcome?: RunBlockItem["status"] | undefined;
  renderStep(item: TraceStep): ReactNode;
}) {
  const [open, setOpen] = useState<boolean>();
  const blocked = outcome === "blocked";
  const activities = items.filter(
    (item): item is TraceActivity => item.type === "tool" || item.type === "compaction",
  );
  const failed =
    outcome === "failed" ||
    items.some(
      (item) =>
        (item.type === "tool" && item.isError) ||
        (item.type === "compaction" && item.status === "error") ||
        (item.type === "subagent" && item.status === "failed"),
    );
  const label = blocked
    ? "Waiting for input"
    : running
      ? (workFoldPhaseLabel(items) ?? "Working")
      : failed
        ? "Activity failed"
        : outcome === "cancelled"
          ? "Activity stopped"
          : activities.some((item) => item.type === "tool")
            ? settledActivityLabel(activities)
            : "Worked";
  const detail =
    (running && workActivityStreamCounts(activities)) ||
    `${items.length} ${items.length === 1 ? "step" : "steps"}`;
  const Glyph = running ? IconHourglass : failed ? IconAlertCircle : IconCircleCheck;

  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine
          status={blocked ? "pending" : running ? "running" : failed ? "error" : undefined}
        >
          <TraceIcon>
            <Glyph />
          </TraceIcon>
          <TraceTitle>
            {running && !blocked ? <WorkingText>{label}</WorkingText> : label}
          </TraceTitle>
          <TraceDescription>{detail}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent keepMounted>
        <Trace>
          {items.map((item) => (
            <div className="min-w-0" key={item.id}>
              {renderStep(item)}
            </div>
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** Keep the execution trace in order with its messages and delivered artifacts. */
export const WorkFold = memo(function WorkFold({
  assistantAgent,
  assistantAgentId,
  run,
  items,
  models,
  cwd,
  onOpenFile,
  onOpenSubagent,
  onOpenPlan,
}: {
  assistantAgent?: AgentInfo | undefined;
  assistantAgentId?: string | undefined;
  run: RunBlockItem;
  items: WorkFoldItem[];
  models?: ModelInfo[];
  cwd?: string | undefined;
  onOpenFile?(path: string, line?: number): void;
  onOpenSubagent?(childSessionId: string): void;
  onOpenPlan?(plan: PlanRef): void;
}) {
  const active = run.status === "running" || run.status === "blocked";
  const parts = traceParts(items);
  const lastTrace = parts.findLast((part) => part.kind === "steps");
  const hasStreamingReply = items.some(
    (item) => item.type === "message" && item.role === "assistant" && item.streaming,
  );
  const hasActivitySurface = parts.some(
    (part) => part.kind === "steps" || (part.kind === "inline" && part.item.type !== "message"),
  );

  function renderItem(item: FoldItem) {
    if (item.type === "thought") {
      return <ReasoningStep item={item} running={active && item.streaming === true} />;
    }
    if (item.type === "notice") {
      return (
        <TraceLine>
          <TraceIcon>
            <IconInfoCircle />
          </TraceIcon>
          <TraceTitle className="whitespace-normal">
            {item.title}
            {item.body ? ` — ${item.body}` : ""}
          </TraceTitle>
        </TraceLine>
      );
    }
    if (item.type === "message") {
      return (
        <MessageBlock
          assistantAgent={assistantAgent}
          assistantAgentId={assistantAgentId}
          content={item.content}
          createdAt={item.createdAt}
          cwd={cwd}
          messageId={item.id}
          messageRole={item.role}
          onOpenFile={onOpenFile}
          streaming={item.streaming ?? false}
          {...(item.attachments ? { attachments: item.attachments } : {})}
          {...(item.contextChips ? { contextChips: item.contextChips } : {})}
          {...(item.skills ? { skills: item.skills } : {})}
          {...(item.sources ? { sources: item.sources } : {})}
          {...(item.sourceStatus ? { sourceStatus: item.sourceStatus } : {})}
        />
      );
    }
    return (
      <WorkActivityRow
        item={item}
        cwd={cwd}
        {...(models ? { models } : {})}
        {...(onOpenFile ? { onOpenFile } : {})}
        {...(onOpenPlan ? { onOpenPlan } : {})}
        {...(onOpenSubagent ? { onOpenSubagent } : {})}
      />
    );
  }

  return (
    <section className="min-w-0 text-sm" aria-label="Execution activity">
      <Trace>
        {!hasActivitySurface && active && !hasStreamingReply ? (
          <TraceLine status={run.status === "blocked" ? "pending" : "running"}>
            <TraceIcon>
              <IconHourglass />
            </TraceIcon>
            <TraceTitle>
              {run.status === "blocked" ? (
                "Waiting for input"
              ) : (
                <WorkingText>{workFoldPhaseLabel(items) ?? "Working"}</WorkingText>
              )}
            </TraceTitle>
          </TraceLine>
        ) : null}
        {!lastTrace && (run.status === "failed" || run.status === "cancelled") ? (
          <TraceLine status={run.status === "failed" ? "error" : undefined}>
            <TraceIcon>
              <IconAlertCircle />
            </TraceIcon>
            <TraceTitle>{run.status === "failed" ? "Run failed" : "Run stopped"}</TraceTitle>
          </TraceLine>
        ) : null}
        {parts.map((part) =>
          part.kind === "inline" ? (
            <div className="min-w-0" key={part.item.id}>
              {renderItem(part.item)}
            </div>
          ) : (
            <TraceSummary
              items={part.items}
              key={part.id}
              outcome={part === lastTrace ? run.status : undefined}
              renderStep={renderItem}
              running={active && !hasStreamingReply && part === lastTrace}
            />
          ),
        )}
      </Trace>
    </section>
  );
});
