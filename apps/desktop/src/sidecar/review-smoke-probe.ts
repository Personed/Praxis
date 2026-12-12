import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";

import { listAgentEventRawPage } from "../main/agent/agent-event-store";
import { evaluateTierMOutcome } from "../main/agent/rev017-evaluation";
import { ReviewArtifactStore } from "../main/agent/review-artifact-store";
import { canonicalSourceSnapshotContentDirectory } from "../main/agent/review-canonical-snapshots";
import { validateReviewContextBundle } from "../main/agent/review-context-bundle";
import { defaultReviewContextArtifactRoot } from "../main/agent/review-context-invocation";
import { ReviewDeliveryStore } from "../main/agent/review-delivery-store";
import {
  type ReviewExecutionScope,
  ReviewExecutionStore,
} from "../main/agent/review-execution-store";
import { ReviewLedgerStore } from "../main/agent/review-ledger-store";
import { validateReviewerChildOutputSemantics } from "../main/agent/reviewer-child-collect";
import { ReviewerChildOutputStore } from "../main/agent/reviewer-child-output-store";
import { runAssistantOutput } from "../main/agent/runtime-subagent-helper";
import { databasePath, getDatabase } from "../main/db/database";
import { IPC_CHANNELS } from "../main/ipc/channels";
import type { AgentReviewAdmission } from "../shared/contracts";
import { app } from "./electron-shim";
import { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";

const PROBE_ENV = "MODUS_REVIEW_SMOKE_PROBE";
const WORKSPACE_ENV = "MODUS_REVIEW_SMOKE_WORKSPACE";
const REPORT_ENV = "MODUS_REVIEW_SMOKE_REPORT";
const PROVIDER_ENV = "MODUS_REVIEW_SMOKE_PROVIDER";
const PHASE_ENV = "MODUS_REVIEW_SMOKE_PHASE";
const MODEL_ENDPOINT_ENV = "MODUS_REVIEW_SMOKE_MODEL_ENDPOINT";
const MODEL_ID_ENV = "MODUS_REVIEW_SMOKE_MODEL_ID";
const MODEL_REPO_ENV = "MODUS_REVIEW_SMOKE_MODEL_REPO";
const MODEL_FILE_ENV = "MODUS_REVIEW_SMOKE_MODEL_FILE";
const MODEL_SHA256_ENV = "MODUS_REVIEW_SMOKE_MODEL_SHA256";
const FIXTURE_MANIFEST_ENV = "MODUS_REVIEW_SMOKE_FIXTURE_MANIFEST";
const BOOT_EVENT = "main-window-ready";

type ProviderMode = "mock" | "local";
const BOOT_TIMEOUT_MS = 30_000;
const MOCK_PUBLICATION_TIMEOUT_MS = 30_000;
const LOCAL_PUBLICATION_TIMEOUT_MS = 2_400_000;
const INVALID_OUTPUT_PREVIEW_CHARS = 4_096;
const LOCAL_PUBLICATION_TIMEOUT_DERIVATION =
  "empirical Lane V budget for the pinned 14B local model: packaged proof run 48937523918 measured first-turn generation up to about 16.6 minutes; productive schema-corrective retry can require a second generation, so worst-case generation is about 33.2 minutes. Adding capture, validation, settlement and publication overhead leaves the probe budget at 2400s; this is a harness bound calibrated to the pinned model, not a product criterion";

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

function smokeProviderMode(env: NodeJS.ProcessEnv = process.env): ProviderMode {
  const provider = env[PROVIDER_ENV] ?? "mock";
  if (provider !== "mock" && provider !== "local") {
    throw new Error(`unsupported review smoke provider: ${provider}`);
  }
  return provider;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the local review smoke provider`);
  return value;
}

function requiredLoopbackEndpoint(): string {
  const endpoint = requiredEnv(MODEL_ENDPOINT_ENV);
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`${MODEL_ENDPOINT_ENV} must be a valid loopback URL`);
  }
  if (url.protocol !== "http:" || (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")) {
    throw new Error(`${MODEL_ENDPOINT_ENV} must be an http loopback URL`);
  }
  return endpoint;
}

type FixtureManifest = {
  fixtureId: string;
  kind: "introduced_defect" | "valid_change" | "preexisting_defect";
  oracle: {
    acceptance?: {
      minLineOverlap?: number;
      minKeywordCoverage?: number;
      requireKindMatch?: boolean;
    };
    regions?: Array<{
      file: string;
      lineStart: number;
      lineEnd: number;
      kind: string;
      keywords?: string[];
    }>;
  };
};

function loadFixtureManifest(): FixtureManifest {
  const path = requiredEnv(FIXTURE_MANIFEST_ENV);
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FixtureManifest>;
  if (
    (parsed.kind !== "introduced_defect" &&
      parsed.kind !== "valid_change" &&
      parsed.kind !== "preexisting_defect") ||
    typeof parsed.fixtureId !== "string" ||
    !parsed.oracle ||
    typeof parsed.oracle !== "object"
  ) {
    throw new Error(`review smoke fixture manifest is invalid: ${path}`);
  }
  return { fixtureId: parsed.fixtureId, kind: parsed.kind, oracle: parsed.oracle };
}

function baseReport(
  reportPath: string,
  workspace: string,
  providerMode: ProviderMode,
): SmokeReport {
  const local = providerMode === "local";
  return {
    schemaVersion: 1,
    kind: "linux-packaged-review-smoke",
    probeScope: local
      ? "packaged verdict smoke: a real pinned local GGUF reviewer exercises the productive review:start admission, reviewer-child execution, durable review pipeline, and strict REV-017 verdict evaluation in the installed app; it measures this small local model, not frontier-model quality. UI click-through is not exercised."
      : "plumbing-only packaged smoke: the deterministic mock provider exercises the productive review:start admission, reviewer-child execution, and durable review pipeline; it is not verdict-quality evidence. UI click-through is not exercised.",
    invocation: {
      mode: "productive-review-start-ipc-handler",
      status: "productive-callsite",
      declaration:
        "the harness invokes the registered productive IPC handler review:start over the real renderer/host-to-sidecar websocket RPC transport; UI click-through is not exercised",
      modelConfiguration: local
        ? "the pinned local GGUF OpenAI-compatible endpoint is configured through the productive model:upsert-custom-provider IPC handler"
        : "the deterministic mock provider is configured through the productive model:upsert-custom-provider IPC handler",
      origin:
        "synthetic durable workspace origin session seeded in the disposable probe SQLite home; no user-created origin session is claimed; the reviewer child session and review run are product-created",
      capture:
        "capture import is harness-level artifact-store plumbing using the terminal review result payload; automatic product capture of diff reviews is not claimed",
      publicationTimeoutMs: local ? LOCAL_PUBLICATION_TIMEOUT_MS : MOCK_PUBLICATION_TIMEOUT_MS,
      ...(local ? { publicationTimeoutDerivation: LOCAL_PUBLICATION_TIMEOUT_DERIVATION } : {}),
    },
    provider: local
      ? {
          kind: "local",
          deterministic: false,
          gguf: true,
          secrets: false,
          endpoint: "loopback",
          modelId: process.env[MODEL_ID_ENV],
          modelRepo: process.env[MODEL_REPO_ENV],
          modelFile: process.env[MODEL_FILE_ENV],
          modelSha256: process.env[MODEL_SHA256_ENV],
          qualityScope:
            "evidence measures the behavior of this specific pinned small local model in the installed package; it is not frontier-model review-quality evidence",
        }
      : {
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

function insertOrigin(workspace: string, compositeModelId: string): void {
  const db = getDatabase();
  const at = now();
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', ?, 'Workspace', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (
    id, workspace_id, title, cwd, status, runtime, model, parent_session_id, created_at, updated_at
  ) values ('origin', 'workspace', 'Origin', ?, 'idle', 'pi-sdk', ?, null, ?, ?)`).run(
    workspace,
    compositeModelId,
    at,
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

type ProbeRpcTransport = { rpcPort: number; rpcToken: string };

async function invokeProductiveIpc<T>(
  transport: ProbeRpcTransport,
  channel: string,
  args: unknown[],
): Promise<{ value: T; transport: string }> {
  const result = await invokeProductIpcOverWebsocket<T>({
    port: transport.rpcPort,
    token: transport.rpcToken,
    channel,
    args,
    timeoutMs: 30_000,
  });
  return { value: result.value, transport: result.transport };
}

async function configureProviderThroughProductIpc(
  transport: ProbeRpcTransport,
  input: { mode: ProviderMode; baseUrl: string; modelId: string },
): Promise<string> {
  const provider = input.mode === "local" ? "review-smoke-local" : "review-smoke-mock";
  await invokeProductiveIpc<unknown>(transport, IPC_CHANNELS.modelUpsertCustomProvider, [
    {
      provider,
      name:
        input.mode === "local"
          ? "Review smoke pinned local model"
          : "Review smoke deterministic mock",
      baseUrl: input.baseUrl,
      apiKey: input.mode === "local" ? "local-no-key" : "mock-no-secret",
      api: "openai-completions",
      authHeader: true,
      models: [
        {
          id: input.modelId,
          name: input.modelId,
          api: "openai-completions",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32768,
          maxTokens: 4096,
        },
      ],
    },
  ]);
  return `${provider}/${input.modelId}`;
}

function reviewRequestEvents(sessionId: string) {
  return listAgentEventRawPage(sessionId, { afterCursor: 0 }).events.filter(
    ({ event }) => event.type === "review.requested",
  );
}

type LifecycleObservation = {
  observedAt: string;
  elapsedMs: number;
  durableAt?: string;
};

type ReviewRunLifecycleRow = {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
};

type ReviewLifecycleTelemetry = {
  waitStartedAt: string;
  timeoutMs: number;
  timeoutDerivation?: string;
  t_firstTurnEnd?: LifecycleObservation;
  t_retryStart?: LifecycleObservation;
  t_retryEnd?: LifecycleObservation;
  t_outputCollected?: LifecycleObservation;
  t_settled?: LifecycleObservation;
  t_published?: LifecycleObservation;
};

function lifecycleObservation(
  startedAtMs: number,
  durableAt?: string | null,
): LifecycleObservation {
  return {
    observedAt: now(),
    elapsedMs: Date.now() - startedAtMs,
    ...(durableAt ? { durableAt } : {}),
  };
}

function reviewRunRows(
  db: ReturnType<typeof getDatabase>,
  childSessionId: string,
): ReviewRunLifecycleRow[] {
  return db
    .prepare(
      `select id, status, started_at as startedAt, completed_at as completedAt
       from agent_runs where session_id = ? order by rowid`,
    )
    .all(childSessionId) as ReviewRunLifecycleRow[];
}

function observeReviewLifecycle(
  db: ReturnType<typeof getDatabase>,
  scope: ReviewExecutionScope,
  telemetry: ReviewLifecycleTelemetry,
  startedAtMs: number,
): void {
  const runs = reviewRunRows(db, scope.sessionScope);
  const first = runs[0];
  const retry = runs[1];
  if (!telemetry.t_firstTurnEnd && first?.completedAt) {
    telemetry.t_firstTurnEnd = lifecycleObservation(startedAtMs, first.completedAt);
  }
  if (!telemetry.t_retryStart && retry) {
    telemetry.t_retryStart = lifecycleObservation(startedAtMs, retry.startedAt);
  }
  if (!telemetry.t_retryEnd && retry?.completedAt) {
    telemetry.t_retryEnd = lifecycleObservation(startedAtMs, retry.completedAt);
  }
  if (
    !telemetry.t_outputCollected &&
    db.prepare("select 1 from reviewer_child_outputs where review_id = ?").get(scope.runId)
  ) {
    telemetry.t_outputCollected = lifecycleObservation(startedAtMs);
  }
  if (
    !telemetry.t_settled &&
    db
      .prepare(
        `select 1 from review_attempt_settlements s
         join review_attempts a on a.id = s.attempt_id where a.review_id = ?`,
      )
      .get(scope.runId)
  ) {
    telemetry.t_settled = lifecycleObservation(startedAtMs);
  }
  if (!telemetry.t_published && reviewEvents(scope.originSessionId).length > 0) {
    telemetry.t_published = lifecycleObservation(startedAtMs);
  }
}

async function captureFirstInvalidation(input: {
  db: ReturnType<typeof getDatabase>;
  report: SmokeReport;
  scope: ReviewExecutionScope;
  bundle: Record<string, unknown>;
  sourceContentDirectory: string;
}): Promise<void> {
  if (input.report.phases.firstOutputInvalidation) return;
  const runs = reviewRunRows(input.db, input.scope.sessionScope);
  const first = runs[0];
  if (!first || runs.length < 2) return;
  const contextBundle = input.bundle.contextBundle as { objective?: unknown } | undefined;
  const sourceSnapshot = input.bundle.sourceSnapshot as { baseline?: unknown } | undefined;
  if (typeof contextBundle?.objective !== "string") {
    input.report.phases.firstOutputInvalidation = {
      reason: "context bundle objective unavailable; first invalidation could not be reproduced",
    };
    return;
  }
  const output = runAssistantOutput(input.scope.sessionScope, first.id);
  if (!output) {
    input.report.phases.firstOutputInvalidation = {
      reason: "first reviewer output unavailable in durable run events",
      firstRunId: first.id,
    };
    return;
  }
  try {
    await validateReviewerChildOutputSemantics(input.scope, {
      text: output,
      objective: contextBundle.objective,
      baseline: sourceSnapshot?.baseline,
      sourceContentDirectory: input.sourceContentDirectory,
    });
    input.report.phases.firstOutputInvalidation = {
      reason:
        "first output revalidated successfully; the retry trigger could not be reproduced from durable output",
      firstRunId: first.id,
      outputChars: output.length,
    };
  } catch (error) {
    input.report.phases.firstOutputInvalidation = {
      reason: error instanceof Error ? error.message : String(error),
      firstRunId: first.id,
      outputChars: output.length,
      outputPreview: output.slice(0, INVALID_OUTPUT_PREVIEW_CHARS),
      outputPreviewTruncated: output.length > INVALID_OUTPUT_PREVIEW_CHARS,
    };
  }

  const retry = runs[1];
  if (!retry) return;
  const retryOutput = runAssistantOutput(input.scope.sessionScope, retry.id);
  if (!retryOutput) {
    input.report.phases.retryOutputInvalidation = {
      reason: "retry reviewer output unavailable in durable run events",
      retryRunId: retry.id,
    };
    return;
  }
  try {
    await validateReviewerChildOutputSemantics(input.scope, {
      text: retryOutput,
      objective: contextBundle.objective,
      baseline: sourceSnapshot?.baseline,
      sourceContentDirectory: input.sourceContentDirectory,
    });
  } catch (error) {
    input.report.phases.retryOutputInvalidation = {
      reason: error instanceof Error ? error.message : String(error),
      retryRunId: retry.id,
      outputChars: retryOutput.length,
      outputPreview: retryOutput.slice(0, INVALID_OUTPUT_PREVIEW_CHARS),
      outputPreviewTruncated: retryOutput.length > INVALID_OUTPUT_PREVIEW_CHARS,
    };
  }
}

async function waitForPublishedReview(
  db: ReturnType<typeof getDatabase>,
  scope: ReviewExecutionScope,
  telemetry: ReviewLifecycleTelemetry,
): Promise<void> {
  const startedAtMs = Date.now();
  const deadline = startedAtMs + telemetry.timeoutMs;
  while (Date.now() < deadline) {
    observeReviewLifecycle(db, scope, telemetry, startedAtMs);
    if (telemetry.t_published) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  observeReviewLifecycle(db, scope, telemetry, startedAtMs);
  throw new Error(
    `productive review did not publish review.result within ${telemetry.timeoutMs}ms`,
  );
}

async function runPhase(
  reportPath: string,
  workspace: string,
  transport: ProbeRpcTransport,
  providerMode: ProviderMode,
): Promise<void> {
  const report = baseReport(reportPath, workspace, providerMode);
  const fixtureManifest = providerMode === "local" ? loadFixtureManifest() : null;
  if (fixtureManifest) {
    report.fixture.id = fixtureManifest.fixtureId;
    report.fixture.kind = fixtureManifest.kind;
    report.fixture.manifest = process.env[FIXTURE_MANIFEST_ENV];
  }
  try {
    await waitForMainWindowReady(reportPath, report);
    report.phases.boot = "main-window-ready";
    check(report, "main window ready observed", true);

    const artifactRoot = defaultReviewContextArtifactRoot();
    report.paths.artifactRoot = artifactRoot;
    const selectionServer = providerMode === "mock" ? await startMockProvider() : null;
    const closeProvider = selectionServer ? selectionServer.close : async () => undefined;
    try {
      const endpoint =
        providerMode === "local"
          ? requiredLoopbackEndpoint()
          : `http://127.0.0.1:${selectionServer?.port}/v1`;
      const modelId =
        providerMode === "local" ? requiredEnv(MODEL_ID_ENV) : "deterministic-reviewer";
      report.provider.endpoint = endpoint;
      const compositeModelId = await configureProviderThroughProductIpc(transport, {
        mode: providerMode,
        baseUrl: endpoint,
        modelId,
      });
      report.provider.modelId = modelId;
      report.phases.modelConfigured = compositeModelId;
      insertOrigin(workspace, compositeModelId);
      report.phases.originSeeded = true;

      const admissionResult = await invokeProductiveIpc<AgentReviewAdmission>(
        transport,
        IPC_CHANNELS.reviewStart,
        [{ cwd: workspace, sessionId: "origin", workspaceId: "workspace" }],
      );
      const admission = admissionResult.value;
      report.invocation.transport = admissionResult.transport;
      report.runId = admission.reviewId;
      report.phases.admission = {
        reviewId: admission.reviewId,
        childSessionId: admission.childSessionId,
        contextSnapshotId: admission.contextSnapshotId,
        status: admission.status,
      };
      check(report, "productive review:start admitted", admission.status === "admitted");
      check(
        report,
        "admission child session differs from origin",
        admission.childSessionId !== "origin",
      );

      const db = getDatabase();
      const ledger = new ReviewLedgerStore(db);
      const admitted = ledger.getRunById(admission.reviewId);
      check(
        report,
        "workspace-action origin persisted",
        admitted.originKind === "workspace_review_action",
      );
      check(
        report,
        "factual request cursor persisted",
        typeof admitted.originRequestEventCursor === "number" && admitted.originAgentRunId === null,
      );
      check(
        report,
        "product-created child session persisted",
        admitted.childSessionId === admission.childSessionId,
      );
      check(report, "source snapshot persisted", typeof admitted.sourceSnapshotId === "string");
      report.phases.snapshotPersisted = admitted.sourceSnapshotId;
      const bundle = await validateReviewContextBundle(admission.contextSnapshotId, artifactRoot);
      check(report, "context bundle validated", Boolean(bundle.contextBundle));
      report.phases.bundleValidated = admission.contextSnapshotId;

      const scope: ReviewExecutionScope = {
        runId: admission.reviewId,
        originSessionId: "origin",
        originAgentRunId: null,
        sourceSnapshotId: admitted.sourceSnapshotId as string,
        sessionScope: admission.childSessionId,
      };
      report.reviewScope = scope;
      const contentDir = canonicalSourceSnapshotContentDirectory(
        artifactRoot,
        admitted.sourceSnapshotId as string,
      );
      check(report, "snapshot content directory exists", existsSync(contentDir));
      report.phases.snapshotContentDirectory = contentDir;
      const childSession = db
        .prepare(
          "select cwd, parent_session_id as parentSessionId, subagent_readonly as subagentReadonly, model from agent_sessions where id = ?",
        )
        .get(admission.childSessionId) as
        | { cwd: string; parentSessionId: string; subagentReadonly: number; model: string | null }
        | undefined;
      check(
        report,
        "reviewer child confined to canonical snapshot copy",
        childSession?.cwd === contentDir,
      );
      check(
        report,
        "reviewer child is read-only under the origin session",
        childSession?.parentSessionId === "origin" && childSession.subagentReadonly === 1,
      );
      check(
        report,
        providerMode === "local"
          ? "reviewer child uses the pinned local model"
          : "reviewer child uses the deterministic mock model",
        childSession?.model === compositeModelId,
      );
      check(
        report,
        providerMode === "local"
          ? "admitted model selection is the pinned local model"
          : "admitted model selection is the deterministic mock",
        admitted.modelSelection.providerId ===
          (providerMode === "local" ? "review-smoke-local" : "review-smoke-mock") &&
          admitted.modelSelection.modelId ===
            (providerMode === "local" ? requiredEnv(MODEL_ID_ENV) : "deterministic-reviewer"),
      );

      const executionStore = new ReviewExecutionStore(db);
      const startedAttempt = executionStore.listAttempts(scope).attempts.at(-1);
      if (startedAttempt) report.attemptId = startedAttempt.attemptId;
      report.phases.executionStarted = startedAttempt?.attemptId ?? null;
      check(report, "execution attempt persisted", typeof startedAttempt?.attemptId === "string");

      const lifecycleTelemetry: ReviewLifecycleTelemetry = {
        waitStartedAt: now(),
        timeoutMs:
          providerMode === "local" ? LOCAL_PUBLICATION_TIMEOUT_MS : MOCK_PUBLICATION_TIMEOUT_MS,
        ...(providerMode === "local"
          ? { timeoutDerivation: LOCAL_PUBLICATION_TIMEOUT_DERIVATION }
          : {}),
      };
      report.phases.lifecycleTelemetry = lifecycleTelemetry;
      try {
        await waitForPublishedReview(db, scope, lifecycleTelemetry);
      } finally {
        await captureFirstInvalidation({
          db,
          report,
          scope,
          bundle,
          sourceContentDirectory: contentDir,
        }).catch((error) => {
          report.phases.firstOutputInvalidation = {
            reason: `first invalidation telemetry capture failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          };
        });
      }
      const delivery = new ReviewDeliveryStore(db);
      const result = delivery.getResult(scope);
      if (!result) throw new Error("productive review result is missing after publication");
      report.resultId = result.resultId;
      report.phases.executionSettled = result.executionStatus;
      check(report, "execution settled completed", result.executionStatus === "completed");

      const findingRows = db
        .prepare(
          "select finding_json as findingJson from review_findings where review_id = ? order by sequence",
        )
        .all(admission.reviewId) as Array<{ findingJson: string }>;
      const findings = findingRows.map(
        (row) =>
          JSON.parse(row.findingJson) as {
            title?: unknown;
            severity?: unknown;
            confidence?: unknown;
            locations?: Array<{ path?: unknown; startLine?: unknown }>;
          },
      );
      report.phases.reviewerOutputCollected = {
        summary: result.summary,
        findingCount: findings.length,
        severities: findings.map((finding) => finding.severity),
        confidences: findings.map((finding) => finding.confidence),
      };
      const reviewerOutput = new ReviewerChildOutputStore(db).getOutput(scope);
      check(report, "reviewer output collected into ledger", reviewerOutput !== null);
      if (providerMode === "mock") {
        check(
          report,
          "deterministic fixture finding persisted with snapshot location",
          findings[0]?.title === "Store rewrite drops the merge of persisted entries" &&
            findings[0].locations?.[0]?.path === "src/store.mjs" &&
            findings[0].locations[0]?.startLine === 4,
        );
      }
      if (fixtureManifest) {
        if (!reviewerOutput) {
          throw new Error("schema-valid reviewer child output was not persisted");
        }
        const evaluation = evaluateTierMOutcome({
          kind: fixtureManifest.kind,
          oracle: fixtureManifest.oracle,
          findings: reviewerOutput.output.findings,
          baselineCompared: reviewerOutput.output.scope.baseline.status === "available",
          unsupportedCount: reviewerOutput.unsupportedHypothesisCount,
        });
        report.phases.verdictEvaluated = {
          ...evaluation,
          fixtureKind: fixtureManifest.kind,
          unsupportedHypothesisCount: reviewerOutput.unsupportedHypothesisCount,
          contractRetryCount: reviewerOutput.contractRetryCount,
          correctiveRetryTelemetry:
            "at most one schema-corrective reviewer retry is explicit product behavior and is persisted in reviewer_child_outputs.contract_retry_count",
        };
        report.phases.structuredFindings = reviewerOutput.output.findings;
        report.phases.unsupportedHypotheses = reviewerOutput.output.unsupportedHypotheses;
        check(report, "strict REV-017 verdict passes in packaged app", evaluation.pass);
      }

      const capturePayload = JSON.stringify(
        {
          schemaVersion: 1,
          kind: "packaged-review-terminal-result",
          note: "harness artifact-store plumbing; automatic product capture is not claimed",
          result,
        },
        null,
        2,
      );
      const captureBytes = Buffer.from(capturePayload, "utf8");
      const captureAttemptId = result.attemptId ?? report.attemptId;
      if (!captureAttemptId) throw new Error("productive review result lacks an attempt id");
      const artifacts = new ReviewArtifactStore(artifactRoot, db);
      const imported = await artifacts.importArtifact(
        scope,
        {
          artifactId: "capture-1",
          attemptId: captureAttemptId,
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

      const resultEvents = reviewEvents("origin");
      const firstCursor = (resultEvents[0]?.event as { eventCursor?: number }).eventCursor;
      const replay = delivery.publish(scope);
      report.phases.published = {
        eventCursor: firstCursor,
        reviewResultType: resultEvents[0]?.event.type,
      };
      check(
        report,
        "productive path published review.result on original session",
        resultEvents.length === 1,
      );
      check(
        report,
        "workspace review request recorded once",
        reviewRequestEvents("origin").length === 1,
      );
      check(report, "same-process redelivery deduplicated", replay.shouldNotify === false);
      report.phases.readyForCrossProcessVerify = true;
    } finally {
      await closeProvider().catch(() => undefined);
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
  transport?: ProbeRpcTransport,
): Promise<void> {
  if (!reviewSmokeProbeActivated(env)) return;
  const workspace = env[WORKSPACE_ENV];
  const reportPath = env[REPORT_ENV];
  const provider = smokeProviderMode(env);
  const phase = env[PHASE_ENV] ?? "run";
  if (!workspace || !reportPath) {
    throw new Error(`${WORKSPACE_ENV} and ${REPORT_ENV} are required in review smoke probe mode`);
  }
  if (phase === "verify") {
    await verifyPhase(resolve(reportPath), resolve(workspace));
    return;
  }
  if (phase !== "run") {
    throw new Error(`unsupported review smoke phase: ${phase}`);
  }
  if (!transport) {
    throw new Error("review smoke probe requires the sidecar RPC transport");
  }
  await runPhase(resolve(reportPath), resolve(workspace), transport, provider);
}
