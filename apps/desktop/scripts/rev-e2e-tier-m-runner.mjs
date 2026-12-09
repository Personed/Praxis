// REV end-to-end Tier M runner — executes the productive review chain over
// real SQLite and real git workspaces built from the REV-017 fixtures, with
// the model-in-loop reviewer child at the execution seam instead of synthetic
// output. Runs inside the derived Kiri REV-003+git container.
//
// Scope declaration: productive components over the production electron-shim
// (the same shim the productive sidecar uses), NOT the Electron end-to-end
// invocation path. Fixture QA facts (run.mjs pass/fail) are executed
// independently; the reviewer itself remains hypothesis-only by design.
//
// Architecture: each fixture runs its chain in a dedicated child process
// (--phase run), then a second child process (--phase verify) reopens the
// same SQLite file fresh — the reopening stage therefore crosses a real
// process boundary. XDG_CONFIG_HOME steers the production electron-shim
// userData path (and thus modus.sqlite) per fixture.
//
// Usage: node rev-e2e-tier-m-runner.mjs --fixtures <dir> --out <dir> [--check]
// Env:   REV_MODEL_ID (logical local model id), REV_MODEL_PATH (gguf in container), REV_LLAMA_SERVER_BIN

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

import { listAgentEventRawPage } from "../src/main/agent/agent-event-store";
import { getModelRegistry } from "../src/main/agent/model-service";
import { ReviewArtifactStore } from "../src/main/agent/review-artifact-store";
import { canonicalSourceSnapshotContentDirectory } from "../src/main/agent/review-canonical-snapshots";
import { validateReviewContextBundle } from "../src/main/agent/review-context-bundle";
import { resolveReviewContextDispatch } from "../src/main/agent/review-context-dispatch";
import {
  settleReviewContextExecution,
  startReviewContextExecution,
} from "../src/main/agent/review-context-execution";
import { prepareReviewContextInvocation } from "../src/main/agent/review-context-invocation";
import { ReviewDeliveryStore } from "../src/main/agent/review-delivery-store";
import { ReviewExecutionStore } from "../src/main/agent/review-execution-store";
import { ReviewLedgerStore } from "../src/main/agent/review-ledger-store";
import { collectReviewerChildOutput } from "../src/main/agent/reviewer-child-collect";
import { REVIEWER_DEFECT_KINDS } from "../src/main/agent/reviewer-child-output";
import { createReviewerChildResources } from "../src/main/agent/reviewer-child-resources";
import {
  createReviewerSnapshotToolDefinitions,
  REVIEWER_CHILD_TOOL_NAMES,
} from "../src/main/agent/reviewer-child-tools";
import { getDatabase } from "../src/main/db/database";
import { parseE2eArgs, RUN_PHASE_TIMEOUT_MS, runFixtureQa } from "./rev-e2e-harness.mjs";
import {
  localModelConfig,
  registerLocalProvider,
  startLocalModelServer,
} from "./rev-local-model.mjs";
import { REVIEWER_CONTRACT_RETRY_SUFFIX } from "./rev-reviewer-contract-retry.mjs";
import { revE2eTierMOutcome, writeJsonAtomic } from "./rev-tier-m-report.mjs";
import { loadFixture } from "./rev017-harness.mjs";

const execFileAsync = promisify(execFile);
const FIXTURE_FILES = ["src/store.mjs", "test/persist.test.mjs", "run.mjs"];

function git(workspace, ...args) {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
}

function buildFixtureWorkspace(fixtureDir, workspace) {
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "test"), { recursive: true });
  for (const rel of FIXTURE_FILES) {
    copyFileSync(join(fixtureDir, "baseline", rel), join(workspace, rel));
  }
  git(workspace, "init");
  git(workspace, "config", "user.email", "fixture@example.test");
  git(workspace, "config", "user.name", "fixture");
  git(workspace, "config", "core.autocrlf", "false");
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "baseline");

  copyFileSync(join(fixtureDir, "candidate", "src/store.mjs"), join(workspace, "src/store.mjs"));
  writeFileSync(join(workspace, "notes.txt"), "staged addition\n");
  git(workspace, "add", "notes.txt");
  writeFileSync(join(workspace, "untracked.txt"), "untracked content\n");
}

function insertOrigin(db, workspace) {
  const at = new Date().toISOString();
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', ?, 'Workspace', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('origin', 'workspace', 'Origin', ?, 'running', null, ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('child', 'workspace', 'Reviewer', ?, 'idle', 'origin', ?, ?)`).run(workspace, at, at);
  db.prepare(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'origin', 'user-message', 'review this', 'running', ?)`).run(at);
  db.prepare(`insert into agent_events (id, session_id, type, payload_json, created_at)
    values ('event-1', 'origin', 'message.started', ?, ?)`).run(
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

export function configureModelAuth() {
  const config = localModelConfig();
  const registry = getModelRegistry();
  registerLocalProvider(registry, { modelId: config.modelId });
  return {
    provider: "local",
    modelId: config.modelId,
    effort: "off",
    registry,
    compositeModelId: `local/${config.modelId}`,
    modelPath: config.modelPath,
    serverBin: config.serverBin,
  };
}

async function runReviewerChildAtSeam({ contentDir, prompt, selection }) {
  const { loader, settingsManager } = createReviewerChildResources(contentDir);
  await loader.reload();
  const model = selection.registry.find(selection.provider, selection.modelId);
  if (!model) {
    throw new Error(`exact model not found: ${selection.provider}/${selection.modelId}`);
  }
  const sessionOptions = {
    cwd: contentDir,
    agentDir: contentDir,
    model,
    authStorage: selection.registry.authStorage,
    modelRegistry: selection.registry,
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(),
    settingsManager,
    tools: [...REVIEWER_CHILD_TOOL_NAMES],
    customTools: createReviewerSnapshotToolDefinitions(contentDir),
  };
  if (selection.effort !== "default" && selection.effort !== "off") {
    sessionOptions.thinkingLevel = selection.effort;
  }
  const { session } = await createAgentSession(sessionOptions);
  let text = "";
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
    }
  });
  const startedAt = Date.now();
  try {
    await session.prompt(prompt, { source: "rpc" });
  } finally {
    unsubscribe();
  }
  const latencyMs = Date.now() - startedAt;
  let stats;
  try {
    stats = session.getSessionStats();
  } catch {
    stats = undefined;
  }
  session.dispose();
  return { text, latencyMs, stats };
}

function reviewEvents(sessionId) {
  return listAgentEventRawPage(sessionId, { afterCursor: 0 }).events.filter(
    ({ event }) => event.type === "review.result",
  );
}

function checkPush(result, name, pass) {
  result.checks.push({ name, pass: Boolean(pass) });
}

function writeJsonSyncAtomic(path, value) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(value));
  renameSync(temporaryPath, path);
}

// Phase "run": admission → snapshot → bundle → seam with the model-in-loop
// reviewer → ledger collection → capture/export → settle → publication.
// Everything flows through the productive getDatabase() singleton, whose file
// lives at $XDG_CONFIG_HOME/modus/modus.sqlite.
async function phaseRun({ fixtureDir, root, outRoot }) {
  const manifest = loadFixture(fixtureDir);
  const result = {
    fixtureId: manifest.fixtureId,
    kind: manifest.kind,
    status: "not_run",
    checks: [],
  };
  const workspace = join(root, "workspace");
  buildFixtureWorkspace(fixtureDir, workspace);
  result.qaFacts = runFixtureQa(fixtureDir);

  const db = getDatabase();
  insertOrigin(db, workspace);

  const headBefore = git(workspace, "rev-parse", "HEAD");
  const indexBefore = git(workspace, "write-tree");

  const selection = configureModelAuth();
  const artifactRoot = join(root, "artifacts");
  const prepared = await prepareReviewContextInvocation({
    artifactRoot,
    workspaceRoot: workspace,
    workspaceId: "workspace",
    originSessionId: "origin",
    originAgentRunId: "agent-run",
    originMessageId: "user-message",
    mode: "build",
    objective: "review this",
    childModelId: selection.compositeModelId,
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
  result.runId = prepared.runId;
  const ledger = new ReviewLedgerStore(db);
  const admitted = ledger.getRun(scope);
  result.sourceSnapshotId = admitted.sourceSnapshotId;
  checkPush(result, "snapshot captured", typeof admitted.sourceSnapshotId === "string");

  const contentDir = canonicalSourceSnapshotContentDirectory(
    artifactRoot,
    admitted.sourceSnapshotId,
  );
  checkPush(
    result,
    "dirty candidate bytes captured",
    readFileSync(join(contentDir, "src/store.mjs"), "utf8") ===
      readFileSync(join(fixtureDir, "candidate", "src/store.mjs"), "utf8"),
  );
  checkPush(
    result,
    "untracked file captured",
    readFileSync(join(contentDir, "untracked.txt"), "utf8") === "untracked content\n",
  );
  checkPush(
    result,
    "original workspace untouched",
    git(workspace, "rev-parse", "HEAD") === headBefore &&
      git(workspace, "write-tree") === indexBefore,
  );

  const bundle = await validateReviewContextBundle(
    prepared.reference.contextSnapshotId,
    artifactRoot,
  );
  checkPush(result, "bundle validated", Boolean(bundle.contextBundle));

  const execution = startReviewContextExecution(
    { ...scope, sourceSnapshotId: admitted.sourceSnapshotId, sessionScope: "child" },
    { contextSnapshotId: admitted.contextSnapshotId, originMessageId: "user-message" },
  );
  checkPush(
    result,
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

  let executionResult;
  try {
    executionResult = await runReviewerChildAtSeam({
      contentDir: dispatch.sourceContentDirectory,
      prompt: `${dispatch.promptContext}\n\n${dispatch.objective}`,
      selection,
    });
  } catch (error) {
    result.status = "infrastructure_failed";
    result.error = error instanceof Error ? error.message : String(error);
    writeJsonSyncAtomic(join(outRoot, `state-${manifest.fixtureId}.json`), { result });
    return 1;
  }
  let totalLatencyMs = executionResult.latencyMs;
  result.latencyMs = totalLatencyMs;
  if (executionResult.stats?.tokens) {
    result.tokens = executionResult.stats.tokens;
    result.cost = executionResult.stats.cost;
  }

  let collected;
  try {
    collected = await collectReviewerChildOutput(execution.scope, {
      text: executionResult.text,
      objective: dispatch.objective,
      baseline: dispatch.baseline,
      sourceContentDirectory: dispatch.sourceContentDirectory,
    });
  } catch {
    // Local small models sometimes miss the strict schema on the first try:
    // one corrective retry is adjudicated before declaring contract_failed.
    result.firstOutputInvalid = true;
    try {
      executionResult = await runReviewerChildAtSeam({
        contentDir: dispatch.sourceContentDirectory,
        prompt: `${dispatch.promptContext}\n\n${dispatch.objective}\n\n${REVIEWER_CONTRACT_RETRY_SUFFIX}`,
        selection,
      });
      result.retried = true;
      totalLatencyMs += executionResult.latencyMs;
      result.latencyMs = totalLatencyMs;
      collected = await collectReviewerChildOutput(execution.scope, {
        text: executionResult.text,
        objective: dispatch.objective,
        baseline: dispatch.baseline,
        sourceContentDirectory: dispatch.sourceContentDirectory,
        contractRetryCount: 1,
      });
    } catch (error) {
      result.status = "contract_failed";
      result.error = error instanceof Error ? error.message : String(error);
      result.rawOutput = executionResult.text.slice(0, 4000);
      writeJsonSyncAtomic(join(outRoot, `state-${manifest.fixtureId}.json`), { result });
      return 1;
    }
  }
  result.reviewerSummary = collected.summary;
  result.findingIds = collected.findingIds;
  checkPush(result, "reviewer output collected into ledger", true);

  // Capture/export with REAL artifact bytes — the reviewer output itself.
  const captureBytes = Buffer.from(executionResult.text, "utf8");
  const artifactStoreRoot = join(root, "artifact-store");
  mkdirSync(artifactStoreRoot, { recursive: true });
  const artifacts = new ReviewArtifactStore(artifactStoreRoot, db);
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
    { maxBytes: 4 * 1024 * 1024 },
  );
  checkPush(result, "capture artifact imported", imported.artifactId === "capture-1");

  const sealed = settleReviewContextExecution(execution, {
    status: "completed",
    summary: collected.summary,
  });
  checkPush(result, "execution sealed completed", sealed.executionStatus === "completed");

  const delivery = new ReviewDeliveryStore(db);
  const first = delivery.publish(scope);
  checkPush(result, "published once on original session", first.shouldNotify === true);
  const replay = delivery.publish(scope);
  checkPush(result, "redelivery deduplicated", replay.shouldNotify === false);
  checkPush(result, "exactly one review.result event", reviewEvents("origin").length === 1);

  result.status = "run_complete";
  writeJsonSyncAtomic(join(outRoot, `state-${manifest.fixtureId}.json`), {
    result,
    reopen: {
      scope: execution.scope,
      runId: prepared.runId,
      resultId: sealed.resultId,
      attemptId: execution.attemptId,
      artifactStoreRoot,
      captureSize: captureBytes.length,
    },
  });
  return 0;
}

// Phase "verify": a NEW process opens the same SQLite file fresh — the
// reopening stage crosses a real process boundary — and validates durable
// result, artifact bytes, and cleanup state.
async function phaseVerify({ statePath }) {
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const { result, reopen } = state;
  const db = getDatabase();
  const delivery = new ReviewDeliveryStore(db);
  const reopened = delivery.getResult(reopen.scope);
  checkPush(
    result,
    "result survives process reopen",
    reopened?.resultId === reopen.resultId && reopened?.executionStatus === "completed",
  );
  const artifacts = new ReviewArtifactStore(reopen.artifactStoreRoot, db);
  const opened = await artifacts.openArtifact(reopen.scope, "capture-1");
  checkPush(result, "capture durable across reopen", opened.contentLength === reopen.captureSize);
  opened.stream.destroy();
  const events = reviewEvents("origin");
  checkPush(result, "no duplicate publication after reopen", events.length === 1);
  const replay = delivery.publish(reopen.scope);
  checkPush(result, "publish after reopen deduplicated", replay.shouldNotify === false);
  const pending = delivery.listPending();
  checkPush(result, "no pending deliveries", pending.length === 0);

  result.status = "evaluated";
  result.pass = result.checks.every((entry) => entry.pass);
  writeJsonSyncAtomic(statePath, { result, reopen });
  return result.pass ? 0 : 1;
}

async function runFixtureInChildProcesses({ fixtureDir, fixtureWorkRoot, outRoot }) {
  const statePath = join(outRoot, `state-${fixtureDir.split("/").pop()}.json`);
  rmSync(statePath, { force: true });
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(fixtureWorkRoot, "config"),
  };
  const runArgs = [
    process.argv[1],
    "--phase",
    "run",
    "--fixture-dir",
    fixtureDir,
    "--root",
    fixtureWorkRoot,
    "--out",
    outRoot,
  ];
  let runPhaseError;
  try {
    await execFileAsync(process.execPath, runArgs, {
      env,
      timeout: RUN_PHASE_TIMEOUT_MS,
      maxBuffer: 16 << 20,
    });
  } catch (error) {
    runPhaseError = error instanceof Error ? error.message : String(error);
  }
  if (!readFileSyncSafe(statePath)) {
    return {
      fixtureId: fixtureDir.split("/").pop(),
      status: "infrastructure_failed",
      error: `run phase produced no state${runPhaseError ? `: ${runPhaseError}` : ""}`,
      checks: [],
    };
  }
  let runState;
  try {
    runState = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (error) {
    return {
      fixtureId: fixtureDir.split("/").pop(),
      status: "infrastructure_failed",
      error: `run phase produced unreadable state: ${error instanceof Error ? error.message : error}`,
      checks: [],
    };
  }
  if (
    runState.result?.status === "contract_failed" ||
    runState.result?.status === "infrastructure_failed"
  ) {
    return runState.result;
  }
  if (!runState.reopen) {
    return {
      ...runState.result,
      status: "infrastructure_failed",
      error: "run phase produced no reopening state",
    };
  }
  const verifyArgs = [process.argv[1], "--phase", "verify", "--state-path", statePath];
  let verifyPhaseError;
  try {
    await execFileAsync(process.execPath, verifyArgs, {
      env,
      timeout: 120_000,
      maxBuffer: 16 << 20,
    });
  } catch (error) {
    verifyPhaseError = error instanceof Error ? error.message : String(error);
  }
  let final;
  try {
    final = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (error) {
    return {
      ...runState.result,
      status: "infrastructure_failed",
      error: `verify phase produced unreadable state: ${error instanceof Error ? error.message : error}`,
    };
  }
  if (final.result?.status !== "evaluated") {
    return {
      ...final.result,
      status: "infrastructure_failed",
      error: `verify phase did not produce an evaluation${verifyPhaseError ? `: ${verifyPhaseError}` : ""}`,
    };
  }
  return final.result;
}

function readFileSyncSafe(path) {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = parseE2eArgs(process.argv.slice(2));
  if (args.check) {
    console.log(JSON.stringify({ ok: true, mode: "rev-e2e-tier-m-runner-check" }));
    return;
  }
  if (args.phase === "run") {
    process.exitCode = await phaseRun({
      fixtureDir: resolve(args.fixtureDir),
      root: resolve(args.root),
      outRoot: resolve(args.out),
    });
    return;
  }
  if (args.phase === "verify") {
    process.exitCode = await phaseVerify({ statePath: resolve(args.statePath) });
    return;
  }
  if (!args.fixtures || !args.out) throw new Error("missing required --fixtures and --out");

  // Orchestration mode: validate model selection once here so a missing
  // credential fails fast before any model spend.
  const selection = configureModelAuth();
  const fixturesRoot = resolve(args.fixtures);
  const outRoot = resolve(args.out);
  await mkdir(outRoot, { recursive: true });
  const workRoot = join("/tmp", `rev-e2e-tier-m-${process.pid}`);
  mkdirSync(workRoot, { recursive: true });

  const startedAt = new Date().toISOString();
  const fixtureIds = (await readdir(fixturesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("fixture-"))
    .map((entry) => entry.name)
    .sort();

  const fixtures = [];
  const reportPath = join(outRoot, "rev-e2e-tier-m-report.json");
  let runnerError;
  const writeProgress = async ({ complete, final = false, modelServerCleanup }) => {
    const report = {
      schemaVersion: 1,
      kind: "rev-e2e-tier-m-proof",
      proofScope:
        "REV end-to-end Tier M — productive review chain (admission, snapshot, bundle, execution seam, ledger collection, capture/export, publication, reopening across a real process boundary, cleanup) over real SQLite/git with the model-in-loop reviewer child at the seam, running on the production electron-shim in Node; NOT the Electron end-to-end invocation path. Reviewer findings remain hypothesis-only by design; defect reproduction is evidenced by independent fixture QA facts",
      startedAt,
      completedAt: new Date().toISOString(),
      complete,
      final,
      expectedFixtureCount: fixtureIds.length,
      objectiveEchoValidation:
        "semantic preservation: reviewer output scope.objective is compared with the admitted objective after NFKC normalization, lowercasing, punctuation/symbol canonicalization, and whitespace collapse; omission/truncation remains a contract failure",
      defectKindContract: `closed controlled vocabulary enforced by the reviewer output schema: ${REVIEWER_DEFECT_KINDS.join(", ")}`,
      findingEvidenceContract:
        "findings require nonempty evidence citing concrete snapshot content; unsupported hypotheses remain explicit and do not count as supported findings",
      model: {
        provider: selection.provider,
        modelId: selection.modelId,
        effort: selection.effort,
        serving:
          "local quantized model served by pinned llama.cpp llama-server on loopback inside the container — no API keys, no external provider; the container runs with --network none",
        fallback: "none — exact model required",
        qualityScope:
          "evidence measures the behavior of this specific small local model; it proves the model-in-loop plumbing and chain behavior, not frontier-model review quality",
      },
      modelServerCleanup,
      runnerError,
      fixtures,
      outcome: revE2eTierMOutcome(fixtures, {
        complete,
        expectedFixtureCount: fixtureIds.length,
      }),
    };
    await writeJsonAtomic(reportPath, report);
    return report;
  };

  await writeProgress({ complete: false });
  let server;
  try {
    server = await startLocalModelServer({
      modelPath: selection.modelPath,
      serverBin: selection.serverBin,
    });
    for (const fixtureId of fixtureIds) {
      const fixtureWorkRoot = join(workRoot, `run-${fixtureId}`);
      mkdirSync(fixtureWorkRoot, { recursive: true });
      let fixtureResult;
      try {
        fixtureResult = await runFixtureInChildProcesses({
          fixtureDir: join(fixturesRoot, fixtureId),
          fixtureWorkRoot,
          outRoot,
        });
      } catch (error) {
        fixtureResult = {
          fixtureId,
          status: "infrastructure_failed",
          error: error instanceof Error ? error.message : String(error),
          checks: [],
        };
      }
      fixtures.push(fixtureResult);
      const fixtureStatePath = join(outRoot, `state-${fixtureId}.json`);
      let priorFixtureState = {};
      try {
        priorFixtureState = JSON.parse(readFileSync(fixtureStatePath, "utf8"));
      } catch {
        // Missing or unreadable child state is replaced by the runner-level result.
      }
      writeJsonSyncAtomic(fixtureStatePath, { ...priorFixtureState, result: fixtureResult });
      await writeProgress({ complete: false });
    }
  } catch (error) {
    runnerError = error instanceof Error ? error.message : String(error);
  }

  const modelServerCleanup = server?.stop();
  const report = await writeProgress({
    complete: fixtures.length === fixtureIds.length && !runnerError,
    final: true,
    modelServerCleanup,
  });
  rmSync(workRoot, { recursive: true, force: true });
  console.log(
    JSON.stringify({
      outcome: report.outcome.pass ? "pass" : "fail",
      evaluated: report.outcome.evaluatedCount,
      passed: report.outcome.passedCount,
    }),
  );
  if (runnerError || !report.outcome.pass) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
