import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { app } from "electron";
import { z } from "zod";
import type { AgentReviewDepth, AgentReviewIssue, AgentReviewResult } from "../../shared/contracts";
import { getDatabase } from "../db/database";
import { readDiff } from "../git/git-service";
import {
  cancelKiriRuntimeConsumer,
  type KiriRuntimeCancelOutcome,
  type KiriRuntimeOperation,
  readKiriRuntimeEvents,
  waitForKiriRuntimeReady,
} from "../kiri/runtime-reverse";
import { findModel, getDefaultModel, getModelRegistry, isUsableModelId } from "./model-service";
import { toolRegistry } from "./tools/registry";

const reviewIssueSchema = z.object({
  severity: z.enum(["low", "medium", "high"]),
  title: z.string().trim().min(1),
  file: z.string().trim().min(1).optional(),
  line: z.number().int().positive().optional(),
  detail: z.string().trim().min(1),
});

const reviewOutputSchema = z.object({
  summary: z.string().trim().min(1),
  issues: z.array(reviewIssueSchema).default([]),
});

function toReviewIssue(
  issue: z.infer<typeof reviewIssueSchema> & { id?: string },
): AgentReviewIssue {
  return {
    id: issue.id ?? randomUUID(),
    severity: issue.severity,
    title: issue.title,
    detail: issue.detail,
    ...(issue.file !== undefined ? { file: issue.file } : {}),
    ...(issue.line !== undefined ? { line: issue.line } : {}),
  };
}

const LOCAL_ANALYSIS_LABEL = "local-analysis-not-review";

type StoredLeaseCancelOutcome = Partial<
  Omit<KiriRuntimeCancelOutcome, "outcome" | "consumerId">
> & {
  outcome: string;
  consumerId: string;
  cancelCallError?: string;
};

type ReviewRuntimeProvenance = {
  consumerId: string;
  operationId: string | null;
  artifactVersion: string | null;
  artifactDigest: string | null;
  manifestSelected: string | null;
  runtimeEventRefs: Array<{ sequence: number; type: string }>;
  diagnosticRefs: string[];
  leaseCancelOutcome: StoredLeaseCancelOutcome;
  runtimeReadyObservedBeforeReviewStart: boolean;
  localExecutionFallbackObserved: boolean;
  preparationFailureKind: string | null;
};

function markLocalAnalysisNotReview(issues: AgentReviewIssue[]): AgentReviewIssue[] {
  return issues.map((issue) => ({
    ...issue,
    title: `${LOCAL_ANALYSIS_LABEL}: ${issue.title}`,
    detail: `${LOCAL_ANALYSIS_LABEL}. ${issue.detail}`,
  }));
}

function insertReview(db: ReturnType<typeof getDatabase>, review: AgentReviewResult): void {
  db.prepare(
    `insert into agent_reviews (
      id, session_id, workspace_id, cwd, depth, status, summary, issues_json, created_at
     )
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    review.id,
    review.sessionId ?? null,
    review.workspaceId ?? null,
    review.cwd,
    review.depth,
    review.status,
    review.summary,
    JSON.stringify(review.issues),
    review.createdAt,
  );
}

function updateReview(db: ReturnType<typeof getDatabase>, review: AgentReviewResult): void {
  db.prepare(
    `update agent_reviews set
      session_id = ?, workspace_id = ?, cwd = ?, depth = ?, status = ?, summary = ?, issues_json = ?
     where id = ?`,
  ).run(
    review.sessionId ?? null,
    review.workspaceId ?? null,
    review.cwd,
    review.depth,
    review.status,
    review.summary,
    JSON.stringify(review.issues),
    review.id,
  );
}

function writeRuntimeProvenance(
  db: ReturnType<typeof getDatabase>,
  review: AgentReviewResult,
  provenance: ReviewRuntimeProvenance,
  now: string,
  mode: "insert" | "update",
): void {
  const values = [
    provenance.consumerId,
    provenance.operationId,
    provenance.artifactVersion,
    provenance.artifactDigest,
    provenance.manifestSelected,
    JSON.stringify(provenance.runtimeEventRefs),
    JSON.stringify(provenance.diagnosticRefs),
    JSON.stringify(provenance.leaseCancelOutcome),
    provenance.runtimeReadyObservedBeforeReviewStart ? 1 : 0,
    provenance.localExecutionFallbackObserved ? 1 : 0,
    provenance.localExecutionFallbackObserved ? LOCAL_ANALYSIS_LABEL : null,
    provenance.preparationFailureKind,
  ];
  if (mode === "insert") {
    db.prepare(
      `insert into agent_review_runtime_provenance (
        review_id, consumer_id, operation_id, artifact_version, artifact_digest, manifest_selected,
        runtime_event_refs_json, diagnostic_refs_json, lease_cancel_outcome_json,
        runtime_ready_observed_before_review_start, local_execution_fallback_observed,
        local_analysis_label, preparation_failure_kind, created_at, updated_at
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(review.id, ...values, now, now);
    return;
  }
  db.prepare(
    `update agent_review_runtime_provenance set
      operation_id = ?, artifact_version = ?, artifact_digest = ?, manifest_selected = ?,
      runtime_event_refs_json = ?, diagnostic_refs_json = ?, lease_cancel_outcome_json = ?,
      runtime_ready_observed_before_review_start = ?, local_execution_fallback_observed = ?,
      local_analysis_label = ?, preparation_failure_kind = ?, updated_at = ?
     where review_id = ? and consumer_id = ?`,
  ).run(
    provenance.operationId,
    provenance.artifactVersion,
    provenance.artifactDigest,
    provenance.manifestSelected,
    JSON.stringify(provenance.runtimeEventRefs),
    JSON.stringify(provenance.diagnosticRefs),
    JSON.stringify(provenance.leaseCancelOutcome),
    provenance.runtimeReadyObservedBeforeReviewStart ? 1 : 0,
    provenance.localExecutionFallbackObserved ? 1 : 0,
    provenance.localExecutionFallbackObserved ? LOCAL_ANALYSIS_LABEL : null,
    provenance.preparationFailureKind,
    now,
    review.id,
    provenance.consumerId,
  );
}

function persistReview(review: AgentReviewResult): AgentReviewResult {
  insertReview(getDatabase(), review);
  return review;
}

function persistInitialReviewWithRuntimeProvenance(
  review: AgentReviewResult,
  provenance: ReviewRuntimeProvenance,
): void {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.exec("begin immediate");
  try {
    insertReview(db, review);
    writeRuntimeProvenance(db, review, provenance, now, "insert");
    db.exec("commit");
  } catch (error) {
    if (db.isTransaction) db.exec("rollback");
    throw error;
  }
}

function settleReviewWithRuntimeProvenance(
  review: AgentReviewResult,
  provenance: ReviewRuntimeProvenance,
): AgentReviewResult {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.exec("begin immediate");
  try {
    updateReview(db, review);
    writeRuntimeProvenance(db, review, provenance, now, "update");
    db.exec("commit");
    return review;
  } catch (error) {
    if (db.isTransaction) db.exec("rollback");
    throw error;
  }
}

function canonicalLeaseCancelOutcome(outcome: StoredLeaseCancelOutcome): string {
  if (
    outcome.outcome === "confirmed_cancelled" &&
    outcome.observedCancellation === true &&
    outcome.automaticCleanupReplayAllowed === false
  ) {
    return "release_observed";
  }
  if (outcome.cancelCallError) return "cancel_call_failed";
  return "outcome_unknown";
}

export type AgentReviewRuntimeProvenanceExport = {
  schemaVersion: 1;
  kind: "rev003-consumer-provenance-export";
  reviewId: string;
  consumerId: string;
  operationId: string | null;
  artifactVersion: string | null;
  artifactDigest: string | null;
  manifestSelected: string | null;
  runtimeEventRefs: Array<{ sequence: number; type: string }>;
  diagnosticRefs: string[];
  leaseCancelOutcome: string;
  leaseCancelOutcomeDetail: StoredLeaseCancelOutcome;
  runtimeReadyObservedBeforeReviewStart: boolean;
  localExecutionFallbackObserved: boolean;
  localAnalysisPresented: boolean;
  localAnalysisLabel: string | null;
  preparationFailureKind: string | null;
};

type ProvenanceRow = {
  consumerId: string;
  operationId: string | null;
  artifactVersion: string | null;
  artifactDigest: string | null;
  manifestSelected: string | null;
  runtimeEventRefsJson: string;
  diagnosticRefsJson: string;
  leaseCancelOutcomeJson: string;
  runtimeReadyObservedBeforeReviewStart: number;
  localExecutionFallbackObserved: number;
  localAnalysisLabel: string | null;
  preparationFailureKind: string | null;
};

/** Canonical durable read/export shape for the REV-003 consumer-convergence evidence adapter. */
export function readAgentReviewRuntimeProvenance(
  reviewId: string,
  db: ReturnType<typeof getDatabase> = getDatabase(),
): AgentReviewRuntimeProvenanceExport | null {
  const row = db
    .prepare(
      `select consumer_id as consumerId, operation_id as operationId,
        artifact_version as artifactVersion, artifact_digest as artifactDigest,
        manifest_selected as manifestSelected, runtime_event_refs_json as runtimeEventRefsJson,
        diagnostic_refs_json as diagnosticRefsJson, lease_cancel_outcome_json as leaseCancelOutcomeJson,
        runtime_ready_observed_before_review_start as runtimeReadyObservedBeforeReviewStart,
        local_execution_fallback_observed as localExecutionFallbackObserved,
        local_analysis_label as localAnalysisLabel, preparation_failure_kind as preparationFailureKind
       from agent_review_runtime_provenance where review_id = ?`,
    )
    .get(reviewId) as ProvenanceRow | undefined;
  if (!row) return null;
  const leaseCancelOutcomeDetail = JSON.parse(
    row.leaseCancelOutcomeJson,
  ) as StoredLeaseCancelOutcome;
  return {
    schemaVersion: 1,
    kind: "rev003-consumer-provenance-export",
    reviewId,
    consumerId: row.consumerId,
    operationId: row.operationId,
    artifactVersion: row.artifactVersion,
    artifactDigest: row.artifactDigest,
    manifestSelected: row.manifestSelected,
    runtimeEventRefs: JSON.parse(row.runtimeEventRefsJson),
    diagnosticRefs: JSON.parse(row.diagnosticRefsJson),
    leaseCancelOutcome: canonicalLeaseCancelOutcome(leaseCancelOutcomeDetail),
    leaseCancelOutcomeDetail,
    runtimeReadyObservedBeforeReviewStart: row.runtimeReadyObservedBeforeReviewStart === 1,
    localExecutionFallbackObserved: row.localExecutionFallbackObserved === 1,
    localAnalysisPresented: row.localExecutionFallbackObserved === 1,
    localAnalysisLabel: row.localAnalysisLabel,
    preparationFailureKind: row.preparationFailureKind,
  };
}

function buildReviewPrompt(diff: string, depth: AgentReviewDepth): string {
  return `You are running a dedicated read-only code review for Modus local changes.

Rules:
- Review only the supplied Git diff.
- Do not modify files.
- Prefer high-confidence correctness, security, data-loss, and regression issues.
- For ${depth} depth, ${depth === "fast" ? "be brief and report only obvious issues" : depth === "deep" ? "inspect thoroughly and include subtle issues when well supported" : "balance signal and coverage"}.
- Return ONLY valid JSON with this shape:
{"summary":"short summary","issues":[{"severity":"low|medium|high","title":"short title","file":"optional path","line":123,"detail":"why this matters"}]}

Git diff:
${diff}`;
}

function extractJsonObject(text: string): string | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  if (fenced) return fenced;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return undefined;
}

export function parseReviewOutput(
  text: string,
  fallbackDiff: string,
): Pick<AgentReviewResult, "summary" | "issues"> & { usedLocalAnalysis: boolean } {
  const candidate = extractJsonObject(text) ?? text.trim();
  try {
    const parsed = reviewOutputSchema.parse(JSON.parse(candidate));
    return {
      summary: parsed.summary,
      issues: parsed.issues.map(toReviewIssue),
      usedLocalAnalysis: false,
    };
  } catch {
    const summary = text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    const fallbackIssues = markLocalAnalysisNotReview(inspectDiff(fallbackDiff));
    return {
      summary:
        summary ??
        (fallbackIssues.length === 0
          ? `${LOCAL_ANALYSIS_LABEL}: review completed, but the model response was not valid JSON; no heuristic issues found.`
          : `${LOCAL_ANALYSIS_LABEL}: review completed with fallback heuristic findings.`),
      issues: fallbackIssues,
      usedLocalAnalysis: true,
    };
  }
}

function requireReviewModel(modelId?: string | null) {
  if (modelId === undefined || modelId === null) {
    const model = getDefaultModel();
    if (!model) {
      throw new Error(
        "No model is configured. Open Settings and connect a provider before reviewing.",
      );
    }
    return model;
  }
  const model = findModel(modelId);
  if (!model || !isUsableModelId(modelId)) {
    throw new Error(`Selected model is unavailable: ${modelId}`);
  }
  return model;
}

async function runPiReview(
  cwd: string,
  diff: string,
  depth: AgentReviewDepth,
  modelId?: string | null,
): Promise<string> {
  const agentDir = join(app.getPath("userData"), "pi-agent");
  mkdirSync(agentDir, { recursive: true });
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    settingsManager,
    systemPromptOverride: () =>
      "You are a read-only code reviewer. You must never edit files or run destructive commands. Return strict JSON only.",
  });
  await loader.reload();

  const selectedModel = requireReviewModel(modelId);
  const sessionOptions: Parameters<typeof createAgentSession>[0] = {
    cwd,
    agentDir,
    model: selectedModel,
    authStorage: getModelRegistry().authStorage,
    modelRegistry: getModelRegistry(),
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(),
    settingsManager,
    tools: toolRegistry.resolveActiveTools("review"),
    customTools: toolRegistry.getCustomToolDefinitions("review"),
  };
  const { session } = await createAgentSession(sessionOptions);

  let text = "";
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
    }
  });

  try {
    await session.prompt(buildReviewPrompt(diff, depth), { source: "rpc" });
    return text;
  } finally {
    unsubscribe();
    session.dispose();
  }
}

function kiriPlatformToken(): string {
  const os =
    process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  const arch = process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : process.arch;
  return `${os}-${arch}`;
}

export async function startAgentReview(input: {
  cwd: string;
  sessionId?: string;
  workspaceId?: string;
  depth?: AgentReviewDepth;
  modelId?: string | null;
  rev003ProbePreparationTimeoutMs?: number;
}): Promise<AgentReviewResult> {
  if (
    input.rev003ProbePreparationTimeoutMs !== undefined &&
    process.env.MODUS_REV003_CONSUMER_PROBE !== "1"
  ) {
    throw new Error("REV-003 probe preparation timeout control is unavailable outside probe mode");
  }
  const unstaged = await readDiff(input.cwd, undefined, "unstaged");
  const staged = await readDiff(input.cwd, undefined, "staged");
  const diff = `${staged.diff}\n${unstaged.diff}`.trim();
  const depth = input.depth ?? "standard";
  const baseReview = {
    id: randomUUID(),
    cwd: input.cwd,
    depth,
    createdAt: new Date().toISOString(),
  };

  if (!diff) {
    return persistReview({
      ...baseReview,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      status: "completed",
      summary: "No local changes to review.",
      issues: [],
    });
  }

  const consumerId = `agent-review:${baseReview.id}`;
  const platform = kiriPlatformToken();
  let runtime: KiriRuntimeOperation | undefined;
  let runtimeEventRefs: ReviewRuntimeProvenance["runtimeEventRefs"] = [];
  let runtimeReadyObserved = false;
  let localExecutionFallbackObserved = false;
  let preparationFailureKind: string | null = null;
  let review: AgentReviewResult;
  const reviewIdentity = {
    ...baseReview,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
  };
  persistInitialReviewWithRuntimeProvenance(
    {
      ...reviewIdentity,
      status: "failed",
      summary:
        "Review did not complete; runtime/review outcome remains uncertain. This durable record is not a review result.",
      issues: [],
    },
    {
      consumerId,
      operationId: null,
      artifactVersion: null,
      artifactDigest: null,
      manifestSelected: null,
      runtimeEventRefs: [],
      diagnosticRefs: [],
      leaseCancelOutcome: {
        outcome: "preparation_pending",
        consumerId,
        observedCancellation: false,
        automaticCleanupReplayAllowed: false,
      },
      runtimeReadyObservedBeforeReviewStart: false,
      localExecutionFallbackObserved: false,
      preparationFailureKind: null,
    },
  );

  try {
    runtime = await waitForKiriRuntimeReady(
      {
        requestId: `agent-review-ready-${baseReview.id}`,
        consumerId,
        installationId: "praxis-kiri-runtime",
        compatibleProfileKey: `${platform}/reviewer-profile-v1`,
        platform,
        ownership: "managed",
      },
      undefined,
      input.rev003ProbePreparationTimeoutMs,
    );
    if (runtime.state !== "ready") {
      const failureEvents = await readKiriRuntimeEvents(runtime.operationId).catch(() => []);
      runtimeEventRefs = failureEvents.map((event) => ({
        sequence: event.sequence,
        type: event.type,
      }));
      const failureEvent = [...failureEvents]
        .reverse()
        .find((event) => event.type === "operation.failed");
      const failureCode =
        failureEvent?.payload && typeof failureEvent.payload === "object"
          ? (failureEvent.payload as { code?: unknown }).code
          : undefined;
      const preparationBlocked =
        runtime.state === "needs_system_action" || failureCode === "PRX_ENV_PERMISSION_REQUIRED";
      throw new Error(
        preparationBlocked
          ? `Kiri preparation is blocked and requires system action (state ${runtime.state}, stage ${runtime.stage})`
          : `Kiri runtime is not ready (state ${runtime.state}, stage ${runtime.stage})`,
      );
    }
    runtimeReadyObserved = true;
    const runtimeEvents = await readKiriRuntimeEvents(runtime.operationId);
    if (runtimeEvents.length === 0) {
      throw new Error("Kiri RuntimeManager readiness has no durable event references");
    }
    runtimeEventRefs = runtimeEvents.map((event) => ({
      sequence: event.sequence,
      type: event.type,
    }));
    const response = await runPiReview(input.cwd, diff, depth, input.modelId);
    const parsed = parseReviewOutput(response, diff);
    localExecutionFallbackObserved = parsed.usedLocalAnalysis;
    review = {
      ...reviewIdentity,
      status: "completed",
      summary: parsed.summary,
      issues: parsed.issues,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    preparationFailureKind = runtimeReadyObserved
      ? null
      : /blocked|needs_system_action/i.test(message)
        ? "preparation_blocked"
        : /timeout|deadline/i.test(message)
          ? "preparation_timeout"
          : /unavailable|malformed|bridge/i.test(message)
            ? "runtime_bridge_failure"
            : "runtime_not_ready";
    localExecutionFallbackObserved = true;
    review = {
      ...reviewIdentity,
      status: "failed",
      summary: `Agent review failed: ${message}`,
      issues: markLocalAnalysisNotReview(inspectDiff(diff)),
    };
  }

  let leaseCancelOutcome: StoredLeaseCancelOutcome;
  try {
    const outcome = await cancelKiriRuntimeConsumer(consumerId, AbortSignal.timeout(5_000));
    leaseCancelOutcome =
      outcome && typeof outcome === "object"
        ? { ...outcome, consumerId, outcome: outcome.outcome ?? "outcome_unknown" }
        : {
            outcome: "outcome_unknown",
            consumerId,
            observedCancellation: false,
            automaticCleanupReplayAllowed: false,
            cancelCallError: "cancel outcome missing",
          };
  } catch (error) {
    leaseCancelOutcome = {
      outcome: "outcome_unknown",
      consumerId,
      observedCancellation: false,
      automaticCleanupReplayAllowed: false,
      cancelCallError: error instanceof Error ? error.message : String(error),
    };
    console.warn("[modus] Could not release the review's Kiri preparation lease.");
  }

  return settleReviewWithRuntimeProvenance(review, {
    consumerId,
    operationId: runtime?.operationId ?? null,
    artifactVersion: runtime?.artifactVersion ?? null,
    artifactDigest: runtime?.artifactDigest ?? null,
    manifestSelected: runtime?.manifestSelected ?? null,
    runtimeEventRefs,
    diagnosticRefs: runtime?.diagnosticRefs ?? [],
    leaseCancelOutcome,
    runtimeReadyObservedBeforeReviewStart: runtimeReadyObserved,
    localExecutionFallbackObserved,
    preparationFailureKind,
  });
}

export function inspectDiff(diff: string): AgentReviewIssue[] {
  const issues: AgentReviewIssue[] = [];
  let currentFile = "";
  let lineNumber = 0;

  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice("+++ b/".length);
      continue;
    }
    if (line.startsWith("@@")) {
      lineNumber = Number(line.match(/\+(\d+)/)?.[1] ?? 0);
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }

    const added = line.slice(1);
    if (/\b(api[_-]?key|secret|password|token)\b\s*[:=]/i.test(added)) {
      issues.push({
        id: randomUUID(),
        severity: "high",
        title: "Possible secret in added code",
        file: currentFile,
        line: lineNumber,
        detail: "This added line looks like it may contain a secret value.",
      });
    }
    if (/\bTODO\b|\bFIXME\b/i.test(added)) {
      issues.push({
        id: randomUUID(),
        severity: "low",
        title: "Unresolved TODO in diff",
        file: currentFile,
        line: lineNumber,
        detail: "A TODO/FIXME was added. Make sure it is intentional before committing.",
      });
    }
    lineNumber += 1;
  }

  return issues;
}
