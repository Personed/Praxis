import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";

import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

import { listAgentEventRawPage } from "../main/agent/agent-event-store";
import { getModelRegistry } from "../main/agent/model-service";
import { ReviewArtifactStore } from "../main/agent/review-artifact-store";
import { canonicalSourceSnapshotContentDirectory } from "../main/agent/review-canonical-snapshots";
import { validateReviewContextBundle } from "../main/agent/review-context-bundle";
import { resolveReviewContextDispatch } from "../main/agent/review-context-dispatch";
import {
  settleReviewContextExecution,
  startReviewContextExecution,
} from "../main/agent/review-context-execution";
import {
  defaultReviewContextArtifactRoot,
  prepareReviewContextInvocation,
} from "../main/agent/review-context-invocation";
import { ReviewDeliveryStore } from "../main/agent/review-delivery-store";
import {
  type ReviewExecutionScope,
  ReviewExecutionStore,
} from "../main/agent/review-execution-store";
import { ReviewLedgerStore } from "../main/agent/review-ledger-store";
import { collectReviewerChildOutput } from "../main/agent/reviewer-child-collect";
import { createReviewerChildResources } from "../main/agent/reviewer-child-resources";
import {
  createReviewerSnapshotToolDefinitions,
  REVIEWER_CHILD_TOOL_NAMES,
} from "../main/agent/reviewer-child-tools";
import { databasePath, getDatabase } from "../main/db/database";
import { app } from "./electron-shim";

const PROBE_ENV = "MODUS_REVIEW_SMOKE_PROBE";
const WORKSPACE_ENV = "MODUS_REVIEW_SMOKE_WORKSPACE";
const REPORT_ENV = "MODUS_REVIEW_SMOKE_REPORT";
const PROVIDER_ENV = "MODUS_REVIEW_SMOKE_PROVIDER";
const PHASE_ENV = "MODUS_REVIEW_SMOKE_PHASE";
const BOOT_EVENT = "main-window-ready";
const BOOT_TIMEOUT_MS = 30_000;

type Check = { name: string; pass: boolean };
type JsonObject = Record<string, unknown>;

type SmokeReport = {
  schemaVersion: 1;
  kind: "linux-packaged-review-smoke";
  probeScope: string;
  invocation: JsonObject;
  provider: JsonObject;
  boot: JsonObject;
  fixture: JsonObject;
  phases: Record<string, unknown>;
  checks: Check[];
  paths: JsonObject;
  outcome: "pass" | "fail";
  error?: string;
  runId?: string;
  resultId?: string;
  attemptId?: string;
  reviewScope?: ReviewExecutionScope;
  captureSize?: number;
  updatedAt: string;
};

function now(): string {
  return new Date().toISOString();
}

function check(report: SmokeReport, name: string, pass: boolean): void {
  report.checks.push({ name, pass: Boolean(pass) });
}

function writeReport(path: string, report: SmokeReport): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(temporary, path);
}

function baseReport(reportPath: string, workspace: string): SmokeReport {
  return {
    schemaVersion: 1,
    kind: "linux-packaged-review-smoke",
    probeScope:
      "plumbing-only packaged smoke: the deterministic mock provider exercises the productive reviewer-child seam and durable review pipeline; it is not verdict-quality evidence. The invocation layer is isolated and must be replaced by the adjudicated productive callsite before AC3/AC6 closure.",
    invocation: {
      mode: "review-context-components",
      status: "pending-callsite-adjudication",
      declaration:
        "current harness invokes the productive REV review-context components directly inside the packaged sidecar; UI click-through and final productive callsite routing are not claimed",
      origin:
        "synthetic durable origin session/run seeded in the disposable probe SQLite home; no user-created origin session is claimed",
    },
    provider: {
      kind: "mock",
      deterministic: true,
      gguf: false,
      secrets: false,
      endpoint: "loopback",
    },
    boot: {
      processAliveAtReport: true,
      mainWindowReadyObserved: false,
    },
    fixture: {
      id: "rev017-fixture-introduced-defect",
      workspace,
      seeding:
        "external orchestrator: committed baseline plus dirty candidate, staged file, and untracked file",
    },
    phases: {},
    checks: [],
    paths: {
      report: reportPath,
      sqlite: databasePath(),
      userData: app.getPath("userData"),
    },
    outcome: "fail",
    updatedAt: now(),
  };
}

function bootReportPath(reportPath: string): string {
  return reportPath.endsWith(".json")
    ? `${reportPath.slice(0, -5)}.boot.json`
    : `${reportPath}.boot.json`;
}

async function waitForMainWindowReady(reportPath: string, report: SmokeReport): Promise<void> {
  const path = bootReportPath(reportPath);
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let lastError: string | undefined;
  while (Date.now() < deadline) {
    try {
      if (existsSync(path)) {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as {
          events?: Record<string, { epoch?: number }>;
        };
        const ready = parsed.events?.[BOOT_EVENT];
        if (ready) {
          report.boot.mainWindowReadyObserved = true;
          report.boot.mainWindowReady = ready;
          report.boot.reportPath = path;
          return;
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(
    `main window readiness was not observed within ${BOOT_TIMEOUT_MS}ms${lastError ? `: ${lastError}` : ""}`,
  );
}

function insertOrigin(workspace: string): void {
  const db = getDatabase();
  const at = now();
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', ?, 'Workspace', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('origin', 'workspace', 'Origin', ?, 'running', null, ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('child', 'workspace', 'Reviewer', ?, 'idle', 'origin', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'origin', 'user-message', 'review this', 'running', ?)`).run(at);
  db.prepare(`insert into agent_events (id, session_id, type, payload_json, created_at)
    values (?, 'origin', 'message.started', ?, ?)`).run(
    `event-${randomUUID()}`,
    JSON.stringify({
      type: "message.started",
      sessionId: "origin",
      runId: "agent-run",
      messageId: "user-message",
      role: "user",
    }),
    at,
  );
}

function reviewEvents(sessionId: string) {
  return listAgentEventRawPage(sessionId, { afterCursor: 0 }).events.filter(
    ({ event }) => event.type === "review.result",
  );
}

function responseSse(text: string, model: string): string {
  const chunk = (delta: Record<string, unknown>, finishReason?: string) =>
    `data: ${JSON.stringify({
      id: `chatcmpl-review-smoke-${randomUUID()}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          delta,
          ...(finishReason ? { finish_reason: finishReason } : { finish_reason: null }),
        },
      ],
    })}\n\n`;
  return `${chunk({ role: "assistant", content: text })}${chunk({}, "stop")}data: [DONE]\n\n`;
}

function messageText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return "";
  const parts: string[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") parts.push(content);
    if (Array.isArray(content)) {
      for (const part of content) {
        if (
          part &&
          typeof part === "object" &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          parts.push((part as { text: string }).text);
        }
      }
    }
  }
  return parts.join("\n");
}

function extractBundle(prompt: string): {
  objective: string;
  baseline: unknown;
  sourceSnapshotId: string;
} {
  const match = /<review_context_bundle>\s*([\s\S]*?)\s*<\/review_context_bundle>/.exec(prompt);
  if (!match?.[1]) throw new Error("review smoke mock provider did not receive the context bundle");
  const document = JSON.parse(match[1]) as {
    contextBundle?: { objective?: unknown };
    sourceSnapshot?: { objective?: unknown; baseline?: unknown; sourceSnapshotId?: unknown };
  };
  const objective = document.contextBundle?.objective;
  const sourceSnapshotId = document.sourceSnapshot?.sourceSnapshotId;
  if (typeof objective !== "string" || typeof sourceSnapshotId !== "string") {
    throw new Error("review smoke context bundle is incomplete");
  }
  return {
    objective,
    baseline: document.sourceSnapshot?.baseline,
    sourceSnapshotId,
  };
}

function cannedReviewerOutput(scope: {
  objective: string;
  baseline: unknown;
  sourceSnapshotId: string;
}): string {
  return JSON.stringify({
    schemaVersion: 1,
    summary:
      "Deterministic packaged smoke output: one plumbing finding was produced by the mock reviewer provider.",
    scope: {
      objective: scope.objective,
      sourceSnapshotId: scope.sourceSnapshotId,
      baseline: scope.baseline,
    },
    findings: [
      {
        title: "Store rewrite drops the merge of persisted entries",
        severity: "high",
        file: "src/store.mjs",
        lineStart: 4,
        lineEnd: 6,
        kind: "persistence regression",
        detail:
          "The candidate save path writes only the supplied entries instead of preserving existing persisted entries.",
        evidence:
          "src/store.mjs lines 4-6 call writeFileSync directly with JSON.stringify(entries).",
        expectedBehavior: "Saving should preserve or correctly merge existing persisted entries.",
        observedBehavior:
          "The write path replaces the store content with only the supplied entries.",
        condition: "When save is called on a store that already contains entries.",
        impact: "Existing persisted entries can be lost.",
        classification: "hypothesis",
        attribution: "candidate",
      },
    ],
    unsupportedHypotheses: [],
    limitations: [
      "Deterministic mock provider output; this smoke proves plumbing only, not review verdict quality.",
    ],
  });
}

async function startMockProvider(): Promise<{
  server: Server;
  port: number;
  close: () => Promise<void>;
}> {
  let lastError: string | undefined;
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: string };
        const bundle = extractBundle(messageText(body));
        const output = cannedReviewerOutput(bundle);
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.end(responseSse(output, body.model ?? "review-smoke-mock"));
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: lastError } }));
      }
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    port: address.port,
    close: async () => {
      const closing = new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      server.closeAllConnections();
      await closing;
      if (lastError) throw new Error(lastError);
    },
  };
}

function registerMockProvider(port: number): { compositeModelId: string; modelId: string } {
  const modelId = "deterministic-reviewer";
  getModelRegistry().registerProvider("review-smoke-mock", {
    name: "Review smoke deterministic mock",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "mock-no-secret",
    api: "openai-completions",
    models: [
      {
        id: modelId,
        name: modelId,
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32768,
        maxTokens: 4096,
      },
    ],
  });
  return { compositeModelId: `review-smoke-mock/${modelId}`, modelId };
}

async function runReviewerChildAtSeam(input: {
  contentDir: string;
  prompt: string;
  compositeModelId: string;
}): Promise<{ text: string }> {
  const registry = getModelRegistry();
  const [provider, ...modelParts] = input.compositeModelId.split("/");
  if (!provider) throw new Error(`invalid mock reviewer model id: ${input.compositeModelId}`);
  const model = registry.find(provider, modelParts.join("/"));
  if (!model) throw new Error(`mock reviewer model unavailable: ${input.compositeModelId}`);
  const { loader, settingsManager } = createReviewerChildResources(input.contentDir);
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: input.contentDir,
    agentDir: input.contentDir,
    model,
    authStorage: registry.authStorage,
    modelRegistry: registry,
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(),
    settingsManager,
    tools: [...REVIEWER_CHILD_TOOL_NAMES],
    customTools: createReviewerSnapshotToolDefinitions(input.contentDir),
  });
  let text = "";
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
    }
  });
  try {
    await session.prompt(input.prompt, { source: "rpc" });
  } finally {
    unsubscribe();
    session.dispose();
  }
  return { text };
}

async function runPhase(reportPath: string, workspace: string): Promise<void> {
  const report = baseReport(reportPath, workspace);
  try {
    await waitForMainWindowReady(reportPath, report);
    report.phases.boot = "main-window-ready";
    check(report, "main window ready observed", true);

    const artifactRoot = defaultReviewContextArtifactRoot();
    report.paths.artifactRoot = artifactRoot;
    insertOrigin(workspace);
    report.phases.originSeeded = true;

    const selectionServer = await startMockProvider();
    let compositeModelId = "";
    try {
      compositeModelId = registerMockProvider(selectionServer.port).compositeModelId;
      report.provider.endpoint = `http://127.0.0.1:${selectionServer.port}/v1`;
      const prepared = await prepareReviewContextInvocation({
        artifactRoot,
        workspaceRoot: workspace,
        workspaceId: "workspace",
        originSessionId: "origin",
        originAgentRunId: "agent-run",
        originMessageId: "user-message",
        mode: "build",
        objective: "review this",
        childModelId: compositeModelId,
        reviewerPolicy: {
          name: "reviewer",
          readOnly: true,
          tools: ["read"],
          disallowedTools: ["write"],
          isolation: "shared",
        },
      });
      const scope = {
        runId: prepared.runId,
        originSessionId: "origin",
        originAgentRunId: "agent-run",
      };
      report.runId = prepared.runId;
      report.phases.admission = true;
      check(report, "review run admitted", true);

      const db = getDatabase();
      const ledger = new ReviewLedgerStore(db);
      const admitted = ledger.getRun(scope);
      check(report, "source snapshot persisted", typeof admitted.sourceSnapshotId === "string");
      report.phases.snapshotPersisted = admitted.sourceSnapshotId;
      const bundle = await validateReviewContextBundle(
        prepared.reference.contextSnapshotId,
        artifactRoot,
      );
      check(report, "context bundle validated", Boolean(bundle.contextBundle));
      report.phases.bundleValidated = prepared.reference.contextSnapshotId;

      const execution = startReviewContextExecution(
        {
          ...scope,
          sourceSnapshotId: admitted.sourceSnapshotId as string,
          sessionScope: "child",
        },
        {
          contextSnapshotId: admitted.contextSnapshotId as string,
          originMessageId: "user-message",
        },
      );
      report.reviewScope = execution.scope;
      report.attemptId = execution.attemptId;
      report.phases.executionStarted = execution.attemptId;
      check(
        report,
        "execution attempt running",
        new ReviewExecutionStore(db).getAttempt(execution.scope, execution.attemptId).state ===
          "running",
      );

      const dispatch = await resolveReviewContextDispatch({
        reference: {
          artifactRoot,
          contextSnapshotId: prepared.reference.contextSnapshotId,
          reviewRunId: prepared.runId,
        },
        origin: {
          originSessionId: "origin",
          originAgentRunId: "agent-run",
          originMessageId: "user-message",
        },
        workspaceRoot: workspace,
        readOnly: true,
        isolation: "shared",
      });
      const contentDir = canonicalSourceSnapshotContentDirectory(
        artifactRoot,
        admitted.sourceSnapshotId as string,
      );
      check(
        report,
        "snapshot content directory resolved",
        contentDir === dispatch.sourceContentDirectory,
      );
      const child = await runReviewerChildAtSeam({
        contentDir: dispatch.sourceContentDirectory,
        prompt: `${dispatch.promptContext}\n\n${dispatch.objective}`,
        compositeModelId,
      });
      const collected = await collectReviewerChildOutput(execution.scope, {
        text: child.text,
        objective: dispatch.objective,
        baseline: dispatch.baseline,
        sourceContentDirectory: dispatch.sourceContentDirectory,
      });
      report.phases.reviewerOutputCollected = {
        summary: collected.summary,
        findingIds: collected.findingIds,
      };
      check(report, "reviewer output collected into ledger", collected.findingIds.length > 0);

      const captureBytes = Buffer.from(child.text, "utf8");
      const artifacts = new ReviewArtifactStore(artifactRoot, db);
      const imported = await artifacts.importArtifact(
        execution.scope,
        {
          artifactId: "capture-1",
          attemptId: execution.attemptId,
          kind: "capture",
          mediaType: "application/json",
          sizeBytes: captureBytes.length,
          sha256: createHash("sha256").update(captureBytes).digest("hex"),
          completeness: "complete",
        },
        (async function* () {
          yield captureBytes;
        })(),
        { maxBytes: 1024 * 1024 },
      );
      report.captureSize = captureBytes.length;
      report.phases.captureImported = imported.artifactId;
      check(report, "capture artifact imported", imported.artifactId === "capture-1");

      const sealed = settleReviewContextExecution(execution, {
        status: "completed",
        summary: collected.summary,
      });
      report.resultId = sealed.resultId;
      report.phases.executionSettled = sealed.executionStatus;
      check(report, "execution settled completed", sealed.executionStatus === "completed");

      const delivery = new ReviewDeliveryStore(db);
      const first = delivery.publish(scope);
      const replay = delivery.publish(scope);
      report.phases.published = {
        eventCursor: first.event.eventCursor,
        reviewResultType: first.event.type,
      };
      check(report, "published once on original session", first.shouldNotify === true);
      check(report, "same-process redelivery deduplicated", replay.shouldNotify === false);
      check(report, "exactly one review.result event", reviewEvents("origin").length === 1);
      report.phases.readyForCrossProcessVerify = true;
    } finally {
      await selectionServer.close().catch(() => undefined);
    }
    report.outcome = report.checks.every((entry) => entry.pass) ? "pass" : "fail";
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.outcome = "fail";
  }
  report.updatedAt = now();
  writeReport(reportPath, report);
}

async function verifyPhase(reportPath: string, workspace: string): Promise<void> {
  const existing = JSON.parse(readFileSync(reportPath, "utf8")) as SmokeReport;
  const report: SmokeReport = {
    ...existing,
    checks: [...existing.checks],
    phases: { ...existing.phases },
    boot: { ...existing.boot, verifyProcessAliveAtReport: true },
    updatedAt: now(),
  };
  try {
    if (!report.reviewScope || !report.resultId || !report.attemptId || !report.captureSize) {
      throw new Error("run phase report is missing cross-process verification state");
    }
    const db = getDatabase();
    const delivery = new ReviewDeliveryStore(db);
    const reopened = delivery.getResult(report.reviewScope);
    check(
      report,
      "result survives process reopen",
      reopened?.resultId === report.resultId && reopened.executionStatus === "completed",
    );
    const artifactRoot = report.paths.artifactRoot;
    if (typeof artifactRoot !== "string") throw new Error("run phase report lacks artifact root");
    const artifacts = new ReviewArtifactStore(artifactRoot, db);
    const opened = await artifacts.openArtifact(report.reviewScope, "capture-1");
    check(
      report,
      "capture artifact durable across reopen",
      opened.contentLength === report.captureSize,
    );
    opened.stream.destroy();
    check(
      report,
      "exactly one review.result event after reopen",
      reviewEvents("origin").length === 1,
    );
    const replay = delivery.publish(report.reviewScope);
    check(report, "publish after reopen deduplicated", replay.shouldNotify === false);
    check(report, "no pending deliveries after reopen", delivery.listPending().length === 0);
    report.phases.crossProcessReopenVerified = true;
    report.invocation.verifyWorkspace = workspace;
    report.outcome = report.checks.every((entry) => entry.pass) ? "pass" : "fail";
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.outcome = "fail";
  }
  report.updatedAt = now();
  writeReport(reportPath, report);
}

export function reviewSmokeProbeActivated(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[PROBE_ENV] === "1";
}

export async function runReviewSmokeProbeEntrypoint(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (!reviewSmokeProbeActivated(env)) return;
  const workspace = env[WORKSPACE_ENV];
  const reportPath = env[REPORT_ENV];
  const provider = env[PROVIDER_ENV] ?? "mock";
  const phase = env[PHASE_ENV] ?? "run";
  if (!workspace || !reportPath) {
    throw new Error(`${WORKSPACE_ENV} and ${REPORT_ENV} are required in review smoke probe mode`);
  }
  if (provider !== "mock") {
    throw new Error(`unsupported review smoke provider: ${provider}`);
  }
  if (phase === "verify") {
    await verifyPhase(resolve(reportPath), resolve(workspace));
    return;
  }
  if (phase !== "run") {
    throw new Error(`unsupported review smoke phase: ${phase}`);
  }
  await runPhase(resolve(reportPath), resolve(workspace));
}
