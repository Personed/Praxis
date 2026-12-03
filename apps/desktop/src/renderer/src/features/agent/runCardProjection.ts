import { getToolUiMeta } from "../../../../shared/tools";
import type {
  RunCardIconName,
  RunCardStatus,
  RunCardStep,
  RunCardStepState,
} from "../../components/ui/run-card";
import type {
  CompactionBlockItem,
  SubagentBlockItem,
  ThoughtBlockItem,
  TimelineBlock,
  TodosBlockItem,
  ToolBlockItem,
  WorkFoldBlockItem,
  WorkFoldItem,
} from "./Timeline";

export type ActivityRunCardProjection = {
  current?: string;
  elapsed: number;
  startedAt: number;
  steps: RunCardStep[];
};

function truncateMiddle(value: string, max = 44): string {
  if (value.length <= max) return value;
  const half = Math.floor((max - 1) / 2);
  return `${value.slice(0, half)}…${value.slice(-half)}`;
}

function targetLabel(args: unknown, primaryArgKey: string | undefined): string {
  if (!primaryArgKey || typeof args !== "object" || args === null) return "";
  const value = (args as Record<string, unknown>)[primaryArgKey];
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).trim();
  return text ? ` ${truncateMiddle(text)}` : "";
}

function toolIcon(tool: ToolBlockItem): RunCardIconName {
  const name = tool.name;
  if (name.includes("terminal") || name === "bash") return "terminal";
  if (name.includes("browser") || name.includes("web")) return "globe";
  if (name.includes("grep") || name.includes("find") || name.includes("search")) return "search";
  if (name.includes("write") || name.includes("edit")) return "pencil";
  if (name.includes("ls") || name.includes("folder")) return "folder";
  if (name.includes("mcp")) return "cloud";
  if (name.includes("read") || name.includes("file")) return "file";
  return "package";
}

function toolStep(tool: ToolBlockItem): RunCardStep {
  const meta = getToolUiMeta(tool.name);
  const running = tool.isComplete !== true && !tool.isError;
  const verb = running ? (meta?.activeVerb ?? meta?.verb ?? tool.name) : (meta?.verb ?? tool.name);
  const state: RunCardStepState = tool.isError ? "failed" : tool.isComplete ? "done" : "running";
  return {
    id: tool.id,
    title: `${verb}${targetLabel(tool.args, meta?.primaryArgKey)}`,
    icon: toolIcon(tool),
    state,
  };
}

function thoughtStep(thought: ThoughtBlockItem): RunCardStep {
  return {
    id: thought.id,
    title: "Thinking",
    icon: "spark",
    state: thought.streaming ? "running" : "done",
  };
}

function compactionStep(compaction: CompactionBlockItem): RunCardStep {
  const state: RunCardStepState =
    compaction.status === "running"
      ? "running"
      : compaction.status === "done"
        ? "done"
        : compaction.status === "aborted"
          ? "skipped"
          : "failed";
  return {
    id: compaction.id,
    title: compaction.status === "running" ? "Compacting context" : "Context compaction",
    icon: "package",
    state,
  };
}

function todosStep(todos: TodosBlockItem): RunCardStep {
  return {
    id: todos.id,
    title: todos.updating ? "Updating to-dos" : "To-dos updated",
    icon: "file",
    state: todos.updating ? "running" : "done",
  };
}

function subagentStep(subagent: SubagentBlockItem): RunCardStep {
  const state: RunCardStepState =
    subagent.status === "running"
      ? "running"
      : subagent.status === "completed"
        ? "done"
        : subagent.status === "cancelled" || subagent.status === "blocked"
          ? "skipped"
          : "failed";
  return {
    id: subagent.id,
    title: `Subagent · ${truncateMiddle(subagent.task || subagent.subagentType)}`,
    icon: "cloud",
    state,
  };
}

function activityStep(item: WorkFoldItem): RunCardStep | null {
  if (item.type === "work-activity-group") return null;
  if (item.type === "tool") return toolStep(item);
  if (item.type === "thought") return thoughtStep(item);
  if (item.type === "compaction") return compactionStep(item);
  if (item.type === "todos") return todosStep(item);
  if (item.type === "subagent") return subagentStep(item);
  return null;
}

function flattenItems(
  items: WorkFoldItem[],
): Array<Exclude<WorkFoldItem, { type: "work-activity-group" }>> {
  return items.flatMap((item) =>
    item.type === "work-activity-group"
      ? item.items
      : [item as Exclude<WorkFoldItem, { type: "work-activity-group" }>],
  );
}

function latestRunningFold(blocks: readonly TimelineBlock[]): WorkFoldBlockItem | undefined {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.type === "work-fold" && block.run.status === "running") return block;
  }
  return undefined;
}

/**
 * Read-only projection of the currently running turn for the RunCard primitive.
 * It uses only concrete timeline items: no fabricated phases are inserted when
 * the model is merely producing text without a visible tool/work item.
 */
export function projectActivityRunCard(
  blocks: readonly TimelineBlock[],
  now = Date.now(),
): ActivityRunCardProjection | null {
  const fold = latestRunningFold(blocks);
  if (!fold) return null;
  const projected = flattenItems(fold.items)
    .map((item) => activityStep(item))
    .filter((step): step is RunCardStep => step !== null);
  if (projected.length === 0 || !projected.some((step) => step.state === "running")) return null;

  let currentAssigned = false;
  const steps = projected.map((step) => {
    if (step.state !== "running" || currentAssigned) {
      return step.state === "running" ? { ...step, state: "pending" as const } : step;
    }
    currentAssigned = true;
    return step;
  });
  const current = steps.find((step) => step.state === "running")?.id;
  return {
    ...(current ? { current } : {}),
    elapsed: Math.max(0, (now - fold.run.startedAt) / 1000),
    startedAt: fold.run.startedAt,
    steps,
  };
}

function todoStepState(status: TodosBlockItem["todos"][number]["status"]): RunCardStepState {
  if (status === "in_progress") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "skipped";
  if (status === "blocked") return "blocked";
  return "pending";
}

export type TodosRunCardProjection = {
  current?: string;
  result: string;
  status: RunCardStatus;
  steps: RunCardStep[];
};

/**
 * Compact projection of the pinned checklist for the floating RunCard, keeping
 * only progress state so the checklist does not consume composer layout.
 */
export function projectTodosRunCard(
  todos: TodosBlockItem["todos"],
  updating: boolean,
): TodosRunCardProjection {
  const steps = todos.map((todo) => ({
    id: todo.id,
    title:
      todo.status === "blocked"
        ? `${todo.content} — blocked${todo.blockedReason ? `: ${todo.blockedReason}` : ""}`
        : todo.content,
    icon: "file" as const,
    state: todoStepState(todo.status),
  }));
  const active = todos.find((todo) => todo.status === "in_progress");
  const blocked = todos.find((todo) => todo.status === "blocked");
  const next = todos.find((todo) => todo.status === "pending");
  const current = active?.id ?? blocked?.id ?? next?.id;
  const done = todos.filter((todo) => todo.status === "completed").length;
  const finished = todos.length > 0 && todos.every((todo) => todo.status === "completed");
  const status: RunCardStatus = finished ? "finished" : updating || active ? "running" : "paused";
  return {
    ...(current && !finished ? { current } : {}),
    result: `${done} of ${todos.length} done`,
    status,
    steps,
  };
}
