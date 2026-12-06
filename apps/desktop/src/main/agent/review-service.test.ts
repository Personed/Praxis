import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewMocks = vi.hoisted(() => {
  const selectedModel = { id: "review-model", provider: "mock-selected" };
  const defaultModel = { id: "default-model", provider: "mock-default" };
  return {
    createAgentSession: vi.fn(),
    loaderOptions: [] as unknown[],
    loaderReload: vi.fn(),
    readDiff: vi.fn(),
    getPath: vi.fn(() => "/tmp"),
    selectedModel,
    defaultModel,
    database: {
      prepare: vi.fn(),
      exec: vi.fn(),
      isTransaction: false,
      runs: [] as Array<{ sql: string; params: unknown[] }>,
    },
  };
});

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: reviewMocks.createAgentSession,
  DefaultResourceLoader: class {
    constructor(options: unknown) {
      reviewMocks.loaderOptions.push(options);
    }
    reload(): Promise<void> {
      return reviewMocks.loaderReload();
    }
  },
  SessionManager: { inMemory: vi.fn(() => ({})) },
  SettingsManager: { inMemory: vi.fn(() => ({})) },
}));

vi.mock("electron", () => ({ app: { getPath: reviewMocks.getPath } }));
vi.mock("../db/database", () => ({ getDatabase: () => reviewMocks.database }));
vi.mock("../git/git-service", () => ({ readDiff: reviewMocks.readDiff }));
vi.mock("./model-service", () => ({
  findModel: vi.fn(() => reviewMocks.selectedModel),
  getDefaultModel: vi.fn(() => reviewMocks.defaultModel),
  getModelRegistry: vi.fn(() => ({ authStorage: {} })),
  isUsableModelId: vi.fn(() => true),
}));
vi.mock("./tools/registry", () => ({
  toolRegistry: {
    resolveActiveTools: vi.fn(() => []),
    getCustomToolDefinitions: vi.fn(() => []),
  },
}));

vi.mock("../kiri/runtime-reverse", () => ({
  cancelKiriRuntimeConsumer: vi.fn(async () => ({
    outcome: "confirmed_cancelled",
    consumerId: "consumer",
    operationId: "operation-ready",
    cancelIntentPersisted: true,
    stopSharedInstallation: false,
    observedCancellation: true,
    automaticCleanupReplayAllowed: false,
  })),
  readKiriRuntimeEvents: vi.fn(async () => [
    { sequence: 1, type: "operation.ready", payload: {}, createdAt: "now" },
  ]),
  waitForKiriRuntimeReady: vi.fn(async () => ({
    schemaVersion: 1,
    requestId: "request-ready",
    operationId: "operation-ready",
    installationId: "praxis-kiri-runtime",
    consumerId: "consumer",
    contractRevision: "2026-12-05-rev004-runtime-manager-contract",
    state: "ready",
    stage: "verify_capabilities",
    platform: "linux-x64",
    artifactVersion: "0.3.0",
    artifactDigest: "a".repeat(64),
    manifestSelected: "matrix#linux-x64",
    ownership: "managed",
    checkpointId: "checkpoint",
    eventSequence: 1,
    diagnosticRefs: [],
    compatibleProfileKey: "linux-x64/reviewer-profile-v1",
    createdAt: "now",
    updatedAt: "now",
  })),
}));

const { startAgentReview, inspectDiff, parseReviewOutput } = await import("./review-service");

describe("review-service", () => {
  let userData: string;

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), "modus-review-service-"));
    reviewMocks.getPath.mockReturnValue(userData);
    reviewMocks.loaderOptions.length = 0;
    reviewMocks.loaderReload.mockReset().mockResolvedValue(undefined);
    reviewMocks.readDiff.mockReset().mockResolvedValue({ diff: "+synthetic review change" });
    reviewMocks.database.prepare.mockReset().mockImplementation((sql: string) => ({
      run: (...params: unknown[]) => {
        reviewMocks.database.runs.push({ sql, params });
      },
    }));
    reviewMocks.database.exec.mockClear();
    reviewMocks.database.runs.length = 0;
    const session = {
      subscribe: vi.fn((listener: (event: unknown) => void) => {
        listener({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_delta",
            delta: '{"summary":"Synthetic review complete","issues":[]}',
          },
        });
        return vi.fn();
      }),
      prompt: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn(),
    };
    reviewMocks.createAgentSession.mockReset().mockResolvedValue({ session });
  });

  afterEach(async () => {
    await rm(userData, { recursive: true, force: true });
  });

  it("keeps the productive review Pi loader from discovering extensions", async () => {
    const result = await startAgentReview({ cwd: userData, modelId: "mock/review-model" });

    expect(result).toMatchObject({ status: "completed", summary: "Synthetic review complete" });
    expect(reviewMocks.loaderOptions).toHaveLength(1);
    expect(reviewMocks.loaderOptions[0]).toMatchObject({ cwd: userData, noExtensions: true });
    expect(reviewMocks.loaderOptions[0]).not.toHaveProperty("additionalExtensionPaths");
    expect(reviewMocks.loaderOptions[0]).not.toHaveProperty("extensionFactories");
    expect(reviewMocks.loaderReload).toHaveBeenCalledOnce();
    expect(reviewMocks.createAgentSession).toHaveBeenCalledOnce();
    expect(reviewMocks.createAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({ model: reviewMocks.selectedModel }),
    );
    const provenanceInsert = reviewMocks.database.runs.find((row) =>
      row.sql.includes("insert into agent_review_runtime_provenance"),
    );
    expect(provenanceInsert?.params[2]).toBeNull();
    expect(JSON.parse(String(provenanceInsert?.params[8]))).toMatchObject({
      outcome: "preparation_pending",
    });
    const provenanceUpdate = reviewMocks.database.runs.find((row) =>
      row.sql.includes("update agent_review_runtime_provenance"),
    );
    expect(provenanceUpdate?.params).toEqual(
      expect.arrayContaining(["operation-ready", "0.3.0", "a".repeat(64), "matrix#linux-x64"]),
    );
    expect(JSON.parse(String(provenanceUpdate?.params[4]))).toEqual([
      { sequence: 1, type: "operation.ready" },
    ]);
    expect(JSON.parse(String(provenanceUpdate?.params[6]))).toMatchObject({
      outcome: "confirmed_cancelled",
      observedCancellation: true,
    });
    expect(provenanceUpdate?.params[12]).toBe(result.id);
    expect(provenanceUpdate?.params[13]).toBe(`agent-review:${result.id}`);
  });

  it("parses strict JSON review output", () => {
    const result = parseReviewOutput(
      '{"summary":"Looks good","issues":[{"severity":"high","title":"Bug","file":"src/a.ts","line":12,"detail":"Breaks flow"}]}',
      "",
    );

    expect(result.summary).toBe("Looks good");
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ severity: "high", title: "Bug" });
    expect(result.issues[0]?.id).toBeTruthy();
  });

  it("parses fenced JSON review output", () => {
    const result = parseReviewOutput('```json\n{"summary":"Done","issues":[]}\n```', "");

    expect(result).toMatchObject({ summary: "Done", issues: [] });
  });

  it("falls back to heuristic issues", () => {
    const diff = `diff --git a/.env b/.env
+++ b/.env
@@ -0,0 +1 @@
+api_key = "secret"`;
    const result = parseReviewOutput("not json", diff);

    expect(result.summary).toBe("not json");
    expect(result.issues[0]?.title).toBe(
      "local-analysis-not-review: Possible secret in added code",
    );
    expect(result.usedLocalAnalysis).toBe(true);
  });

  it("detects heuristic TODO and secrets", () => {
    const diff = `diff --git a/src/a.ts b/src/a.ts
+++ b/src/a.ts
@@ -1,0 +1,2 @@
+const token = "abc";
+// TODO finish`;

    expect(inspectDiff(diff).map((issue) => issue.title)).toEqual([
      "Possible secret in added code",
      "Unresolved TODO in diff",
    ]);
  });
});

describe("review runtime provenance export", () => {
  it("reads the canonical persisted provenance shape with release outcome mapping", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec(`
      create table agent_review_runtime_provenance (
        review_id text primary key,
        consumer_id text not null,
        operation_id text,
        artifact_version text,
        artifact_digest text,
        manifest_selected text,
        runtime_event_refs_json text not null,
        diagnostic_refs_json text not null,
        lease_cancel_outcome_json text not null,
        runtime_ready_observed_before_review_start integer not null,
        local_execution_fallback_observed integer not null,
        local_analysis_label text,
        preparation_failure_kind text,
        created_at text not null,
        updated_at text not null
      );
    `);
    db.prepare(
      `insert into agent_review_runtime_provenance values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "review-1",
      "agent-review:review-1",
      "operation-1",
      "0.3.0",
      "a".repeat(64),
      "matrix#linux-x64",
      JSON.stringify([{ sequence: 1, type: "operation.ready" }]),
      JSON.stringify(["diag-1"]),
      JSON.stringify({
        outcome: "confirmed_cancelled",
        consumerId: "agent-review:review-1",
        operationId: "operation-1",
        cancelIntentPersisted: true,
        stopSharedInstallation: false,
        observedCancellation: true,
        automaticCleanupReplayAllowed: false,
      }),
      1,
      0,
      null,
      null,
      "now",
      "now",
    );

    const { readAgentReviewRuntimeProvenance } = await import("./review-service");
    expect(readAgentReviewRuntimeProvenance("review-1", db as never)).toMatchObject({
      schemaVersion: 1,
      kind: "rev003-consumer-provenance-export",
      reviewId: "review-1",
      consumerId: "agent-review:review-1",
      operationId: "operation-1",
      artifactDigest: "a".repeat(64),
      runtimeEventRefs: [{ sequence: 1, type: "operation.ready" }],
      diagnosticRefs: ["diag-1"],
      leaseCancelOutcome: "release_observed",
      runtimeReadyObservedBeforeReviewStart: true,
      localExecutionFallbackObserved: false,
      localAnalysisPresented: false,
    });
    db.close();
  });
});
