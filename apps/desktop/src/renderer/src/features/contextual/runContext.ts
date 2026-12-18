import type { AgentEvent, WorkingChangeStats } from "../../../../shared/contracts";

const MAX_OUTPUT = 16_384;
type TestSummary = {
  failed: number;
  passed?: number;
  location?: { path: string; line: number };
};

export function localPath(path: string): boolean {
  return (
    !!path &&
    !/[:\\\p{Cc}\p{Cf}]/u.test(path) &&
    path.split("/").every((part) => part !== "." && part !== ".." && part !== "")
  );
}

function testCommand(event: Extract<AgentEvent, { type: "tool.started" }>) {
  if (
    event.mcp ||
    !/^(?:bash|shell|terminal|exec_command|run_command|powershell)$/i.test(event.toolName)
  )
    return false;
  const args = event.args;
  if (!args || typeof args !== "object" || !("command" in args) || typeof args.command !== "string")
    return false;
  return /(?:^|&&|;)\s*(?:(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:test(?::[\w-]+)?|t)|(?:(?:npx|pnpm(?: exec)?|yarn|bunx|python3? -m)\s+)?(?:pytest|vitest|jest))(?:\s|$)/i.test(
    args.command.slice(0, 1024),
  );
}

/** Only extract counts and a relative, changed text file. Never render the raw log. */
export function testSummary(text: string, changes?: WorkingChangeStats): TestSummary | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR escapes wrap colored Vitest output.
  const output = text.slice(-MAX_OUTPUT).replace(/\u001b\[[0-9;]*m/g, "");
  const summary = output
    .split(/\r?\n/)
    .reverse()
    .find((line) => /^\s*(?:Tests\s*:?\s+|={2,}\s*)?\d{1,7} (?:passed|failed)\b/i.test(line));
  if (!summary) return undefined;
  const failed = Number(/\b(\d{1,7}) failed\b/i.exec(summary)?.[1] ?? 0);
  const passed = /\b(\d{1,7}) passed\b/i.exec(summary)?.[1];
  if (!failed && !passed) return undefined;
  const result: TestSummary = { failed, ...(passed ? { passed: Number(passed) } : {}) };
  if (!failed || !changes) return result;
  for (const match of output.matchAll(
    /(?:^|[\s(])(?:\.\/)?([^\s():]{1,260}):(\d{1,7})(?=[:\s)]|$)/gm,
  )) {
    const [, path, line] = match;
    if (
      path &&
      localPath(path) &&
      Number(line) > 0 &&
      changes.files.some((file) => file.path === path && !file.binary)
    ) {
      result.location = { path, line: Number(line) };
      break;
    }
  }
  return result;
}

export type RunContext = {
  runId: string;
  changes?: WorkingChangeStats;
  tests?: TestSummary;
  revision?: string;
};

/** Walk back only through this session's last settled turn. Older pages may be incomplete. */
export function runContext(
  items: readonly { event: AgentEvent }[],
  sessionId: string,
): RunContext | undefined {
  let run: RunContext | undefined;
  const calls = new Map<string, string>();
  for (let i = items.length - 1; i >= 0 && i >= items.length - 2048; i--) {
    const event = items[i]?.event;
    if (!event || event.sessionId !== sessionId) continue;
    if (
      event.type === "session.branch_changed" ||
      event.type === "checkpoint.restored" ||
      event.type === "run.cancelled" ||
      event.type === "run.blocked"
    )
      break;
    if (event.type === "run.completed" || event.type === "run.failed") {
      if (run) break;
      const changes = event.type === "run.completed" ? event.changes : undefined;
      run = { runId: event.runId, ...(changes ? { changes } : {}) };
      continue;
    }
    if (event.type === "run.started") return event.runId === run?.runId ? run : undefined;
    if (!run || ("runId" in event && event.runId && event.runId !== run.runId)) continue;
    if (event.type === "harness.task_state" && !run.revision && event.state.revision)
      run.revision = event.state.revision;
    if (run.tests) continue;
    if (
      event.type === "tool.ended" &&
      !event.aborted &&
      !event.skipped &&
      !event.timedOut &&
      calls.size < 24
    ) {
      calls.set(event.toolCallId, "");
    } else if (event.type === "tool.output") {
      const tail = calls.get(event.toolCallId);
      if (tail !== undefined && tail.length < MAX_OUTPUT)
        calls.set(event.toolCallId, event.output.slice(tail.length - MAX_OUTPUT) + tail);
    } else if (event.type === "tool.started") {
      const text = calls.get(event.toolCallId);
      calls.delete(event.toolCallId);
      if (testCommand(event)) {
        if (!text) break;
        const tests = testSummary(text, run.changes);
        if (tests) run.tests = tests;
        else break; // do not revive an older failure after an unrecognized retry
      }
    }
  }
  return run;
}
