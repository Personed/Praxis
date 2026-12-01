import type { TimelineBlock, ToolBlockItem, WorkFoldItem } from "./Timeline";

export type ThreadSummaryPoint = {
  id: string;
  text: string;
  messageId?: string;
};

export type ThreadSummaryFile = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  messageId?: string;
};

export type ThreadSummaryData = {
  runId: string;
  messageId?: string;
  summary: ThreadSummaryPoint[];
  decisions: ThreadSummaryPoint[];
  questions: ThreadSummaryPoint[];
  files: ThreadSummaryFile[];
};

const MAX_POINTS = 4;
const MAX_TEXT = 180;

function cleanMarkdown(value: string): string {
  return value
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value: string): string {
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1).trimEnd()}…` : value;
}

function proseLines(markdown: string): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const cleaned = cleanMarkdown(line);
    if (cleaned) lines.push(cleaned);
  }
  return lines;
}

function splitProse(markdown: string): string[] {
  const lines = proseLines(markdown);
  const bullets = lines.filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line));
  const source = bullets.length > 0 ? bullets.map(cleanMarkdown) : lines;
  const sentences = source.flatMap((line) => {
    if (line.length <= MAX_TEXT) return [line];
    return line.split(/(?<=[.!?])\s+/).map((part) => part.trim());
  });
  return sentences.map(clip).filter((line) => line.length > 0);
}

function flattenWorkItems(items: WorkFoldItem[]): TimelineBlock[] {
  const flattened: TimelineBlock[] = [];
  for (const item of items) {
    if (item.type === "work-activity-group") flattened.push(...item.items);
    else flattened.push(item);
  }
  return flattened;
}

function objectStrings(value: unknown, keys: Set<string>, output: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) objectStrings(item, keys, output);
    return output;
  }
  if (!value || typeof value !== "object") return output;
  for (const [key, entry] of Object.entries(value)) {
    if (keys.has(key) && typeof entry === "string" && entry.trim()) output.push(entry);
    else if (entry && typeof entry === "object") objectStrings(entry, keys, output);
  }
  return output;
}

function fileStatus(toolName: string): ThreadSummaryFile["status"] {
  const name = toolName.toLowerCase();
  if (name.includes("delete") || name.includes("remove")) return "deleted";
  if (name.includes("rename") || name.includes("move")) return "renamed";
  if (name.includes("create")) return "added";
  return "modified";
}

const PATH_KEYS = new Set(["path", "file", "filePath", "file_path", "targetFile", "target_file"]);
const WRITE_TOOL_PATTERN = /write|edit|patch|create|delete|remove|rename|move|apply/i;

function filesFromTools(tools: ToolBlockItem[]): ThreadSummaryFile[] {
  const files: ThreadSummaryFile[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!WRITE_TOOL_PATTERN.test(tool.name)) continue;
    for (const path of objectStrings(tool.args, PATH_KEYS)) {
      const normalized = path.trim();
      if (!normalized || normalized.startsWith("-") || seen.has(normalized)) continue;
      seen.add(normalized);
      files.push({ path: normalized, status: fileStatus(tool.name) });
    }
  }
  return files.slice(0, 8);
}

function point(id: string, text: string, messageId?: string): ThreadSummaryPoint {
  return { id, text, ...(messageId ? { messageId } : {}) };
}

/** Build a deterministic, local summary for the newest completed turn in visible timeline blocks. */
export function threadSummaryForLatestTurn(blocks: TimelineBlock[]): ThreadSummaryData | undefined {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.type !== "work-fold" || block.run.status !== "completed") continue;
    const items = flattenWorkItems(block.items);
    const assistantMessages = items.filter(
      (item): item is Extract<TimelineBlock, { type: "message" }> =>
        item.type === "message" && item.role === "assistant" && item.content.trim().length > 0,
    );
    const answer = block.run.answer ?? assistantMessages.map((item) => item.content).join("\n\n");
    const messageId = assistantMessages.at(-1)?.id ?? block.run.answerMessageId;
    const lines = splitProse(answer);
    if (lines.length === 0) return undefined;

    const questions = lines
      .filter((line) => line.endsWith("?"))
      .slice(0, 3)
      .map((text, pointIndex) =>
        point(`question-${block.run.runId}-${pointIndex}`, text, messageId),
      );
    const decisions = lines
      .filter((line) =>
        /^(decid|decision|chose|choose|use|using|because|escolh|decidi|usar|usamos)\b/i.test(line),
      )
      .slice(0, 3)
      .map((text, pointIndex) =>
        point(`decision-${block.run.runId}-${pointIndex}`, text, messageId),
      );
    const decisionTexts = new Set(decisions.map((item) => item.text));
    const questionTexts = new Set(questions.map((item) => item.text));
    const summary = lines
      .filter((line) => !decisionTexts.has(line) && !questionTexts.has(line))
      .slice(0, MAX_POINTS)
      .map((text, pointIndex) =>
        point(`summary-${block.run.runId}-${pointIndex}`, text.replace(/\.$/, ""), messageId),
      );
    const tools = items.filter((item): item is ToolBlockItem => item.type === "tool");

    if (summary.length === 0) return undefined;
    return {
      runId: block.run.runId,
      ...(messageId ? { messageId } : {}),
      summary,
      decisions,
      questions,
      files: filesFromTools(tools),
    };
  }
  return undefined;
}
