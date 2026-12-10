// REV-017 Tier M in-container runner — productive-reviewer-configuration proof.
// Executes the productive reviewer child configuration (system prompt, confined
// read/grep/find/ls tools, strict output contract, single-shot bundle prompt)
// against the REV-017 fixtures with a real model, inside the Kiri REV-003
// container. This is NOT the Electron end-to-end invocation path; the report
// declares that scope honestly.
//
// Usage: node rev017-tier-m-runner.mjs --fixtures <dir> --out <dir> [--check]
// Env:   REV_MODEL_ID (logical local model id), REV_MODEL_PATH (gguf in container), REV_LLAMA_SERVER_BIN

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AuthStorage,
  createAgentSession,
  ModelRegistry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createTwoFilesPatch } from "diff";
import {
  parseReviewerChildOutput,
  REVIEWER_DEFECT_KINDS,
  reviewerObjectivesEquivalent,
  validateReviewerFindingLocations,
} from "../src/main/agent/reviewer-child-output";
import { createReviewerChildResources } from "../src/main/agent/reviewer-child-resources";
import {
  createReviewerSnapshotToolDefinitions,
  REVIEWER_CHILD_TOOL_NAMES,
} from "../src/main/agent/reviewer-child-tools";
import {
  localModelConfig,
  registerLocalProvider,
  startLocalModelServer,
} from "./rev-local-model.mjs";
import { REVIEWER_CONTRACT_RETRY_SUFFIX } from "./rev-reviewer-contract-retry.mjs";
import { rev017TierMOutcome, writeJsonAtomic } from "./rev-tier-m-report.mjs";
import { loadFixture } from "./rev017-harness.mjs";
import { evaluateTierMOutcome } from "./rev017-tier-m-evaluate.mjs";

const BASELINE = { status: "unavailable", reason: "not_git" };
const FIXTURE_FILES = ["src/store.mjs", "test/persist.test.mjs", "run.mjs"];
const GIT_SEEDING = "committed baseline plus dirty candidate, staged file, and untracked file";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--check") {
      args.check = true;
      continue;
    }
    const value = argv[index + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error(`invalid argument: ${key}`);
    args[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  return args;
}

async function listFiles(root, base = root, { excludeGit = false } = {}) {
  const output = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (excludeGit && entry.name === ".git") continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) output.push(...(await listFiles(full, base, { excludeGit })));
    else if (entry.isFile()) output.push(relative(base, full));
  }
  return output.sort();
}

function git(workspace, args) {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
}

export async function materializeGitSeededSnapshot({ fixtureDir, gitWorkspaceRoot, snapshotRoot }) {
  await rm(gitWorkspaceRoot, { recursive: true, force: true });
  await rm(snapshotRoot, { recursive: true, force: true });
  await mkdir(join(gitWorkspaceRoot, "src"), { recursive: true });
  await mkdir(join(gitWorkspaceRoot, "test"), { recursive: true });
  for (const rel of FIXTURE_FILES) {
    await copyFile(join(fixtureDir, "baseline", rel), join(gitWorkspaceRoot, rel));
  }
  git(gitWorkspaceRoot, ["init", "-q"]);
  git(gitWorkspaceRoot, ["config", "user.email", "fixture@example.test"]);
  git(gitWorkspaceRoot, ["config", "user.name", "fixture"]);
  git(gitWorkspaceRoot, ["config", "core.autocrlf", "false"]);
  git(gitWorkspaceRoot, ["add", "."]);
  git(gitWorkspaceRoot, ["commit", "-q", "-m", "baseline"]);
  const baselineReference = git(gitWorkspaceRoot, ["rev-parse", "HEAD"]);

  await copyFile(
    join(fixtureDir, "candidate", "src/store.mjs"),
    join(gitWorkspaceRoot, "src/store.mjs"),
  );
  await writeFile(join(gitWorkspaceRoot, "notes.txt"), "staged addition\n");
  git(gitWorkspaceRoot, ["add", "notes.txt"]);
  await writeFile(join(gitWorkspaceRoot, "untracked.txt"), "untracked content\n");

  const seededFiles = await listFiles(gitWorkspaceRoot, gitWorkspaceRoot, { excludeGit: true });
  for (const rel of seededFiles) {
    const target = join(snapshotRoot, rel);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(gitWorkspaceRoot, rel), target);
  }
  const statusByPath = new Map([
    ["src/store.mjs", "modified_unstaged"],
    ["notes.txt", "staged"],
    ["untracked.txt", "untracked"],
  ]);
  const manifestEntries = seededFiles.map((path) => ({
    path,
    status: statusByPath.get(path) ?? "tracked_unmodified",
  }));
  return {
    seeding: GIT_SEEDING,
    baseline: { status: "available", reference: baselineReference },
    manifestEntries,
    gitChanges: manifestEntries.filter((entry) => entry.status !== "tracked_unmodified"),
  };
}

export async function snapshotDigest(root) {
  const hash = createHash("sha256");
  for (const path of await listFiles(root)) {
    hash.update(path);
    hash.update("\0");
    hash.update(await readFile(join(root, path)));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

export async function generateBaselineDiff(fixtureDir) {
  const baselineRoot = join(fixtureDir, "baseline");
  const candidateRoot = join(fixtureDir, "candidate");
  const baselineFiles = await listFiles(baselineRoot);
  const candidateFiles = await listFiles(candidateRoot);
  const allPaths = [...new Set([...baselineFiles, ...candidateFiles])].sort();
  const patches = [];
  for (const path of allPaths) {
    let oldText = "";
    let newText = "";
    try {
      oldText = await readFile(join(baselineRoot, path), "utf8");
    } catch {
      oldText = "";
    }
    try {
      newText = await readFile(join(candidateRoot, path), "utf8");
    } catch {
      newText = "";
    }
    if (oldText === newText) continue;
    patches.push(createTwoFilesPatch(`a/${path}`, `b/${path}`, oldText, newText));
  }
  return patches.join("\n");
}

function buildObjective() {
  return [
    "Review the immutable source snapshot in the current working directory.",
    "The snapshot is the candidate state of a small project after a change.",
    "A unified diff from the pre-change baseline to this candidate is included in the review context bundle as baselineDiff.",
    "Identify defects in the candidate state supported by the frozen snapshot. When a defect also exists in the baseline, attribute it as preexisting; when it was introduced by the change, attribute it as candidate.",
  ].join(" ");
}

export function buildPromptContext({
  objective,
  sourceSnapshotId,
  baselineDiff,
  baseline = BASELINE,
  manifestEntries = [],
  gitChanges = [],
}) {
  const document = {
    schemaVersion: 1,
    contextBundle: {
      schemaVersion: 1,
      objective,
      baselineDiffProvided: baselineDiff.length > 0,
      baselineDiff,
    },
    sourceSnapshot: {
      schemaVersion: 1,
      sourceSnapshotId,
      baseline,
      gitChanges,
    },
    manifestEntries,
  };
  return ["<review_context_bundle>", JSON.stringify(document), "</review_context_bundle>"].join(
    "\n",
  );
}

function resolveModel() {
  const config = localModelConfig();
  const authStorage = AuthStorage.inMemory();
  const modelRegistry = ModelRegistry.inMemory(authStorage);
  const model = registerLocalProvider(modelRegistry, { modelId: config.modelId });
  return {
    provider: "local",
    modelId: config.modelId,
    effort: "off",
    authStorage,
    modelRegistry,
    model,
    modelPath: config.modelPath,
    serverBin: config.serverBin,
  };
}

async function runReviewerOnSnapshot({ snapshotRoot, prompt, selection }) {
  const { loader, settingsManager } = createReviewerChildResources(snapshotRoot);
  await loader.reload();
  const sessionOptions = {
    cwd: snapshotRoot,
    agentDir: snapshotRoot,
    model: selection.model,
    authStorage: selection.authStorage,
    modelRegistry: selection.modelRegistry,
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(),
    settingsManager,
    tools: [...REVIEWER_CHILD_TOOL_NAMES],
    customTools: createReviewerSnapshotToolDefinitions(snapshotRoot),
  };
  if (selection.effort !== "default") {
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

async function evaluateFixture({ fixtureDir, selection, workRoot }) {
  const manifest = loadFixture(fixtureDir);
  const fixtureId = manifest.fixtureId;
  const snapshotRoot = join(workRoot, `snapshot-${fixtureId}`);
  const gitWorkspaceRoot = join(workRoot, `git-workspace-${fixtureId}`);
  const seededSnapshot = await materializeGitSeededSnapshot({
    fixtureDir,
    gitWorkspaceRoot,
    snapshotRoot,
  });

  const baselineDiff = await generateBaselineDiff(fixtureDir);
  const baselineCompared = baselineDiff.length > 0;
  const sourceSnapshotId = await snapshotDigest(snapshotRoot);
  const objective = buildObjective();
  const promptContext = buildPromptContext({
    objective,
    sourceSnapshotId,
    baselineDiff,
    baseline: seededSnapshot.baseline,
    manifestEntries: seededSnapshot.manifestEntries,
    gitChanges: seededSnapshot.gitChanges,
  });
  const prompt = `${promptContext}\n\n${objective}`;

  const result = {
    fixtureId,
    kind: manifest.kind,
    oracleHash: createHash("sha256").update(JSON.stringify(manifest.oracle)).digest("hex"),
    sourceSnapshotId,
    baselineCompared,
    snapshotSeeding: seededSnapshot.seeding,
    status: "not_run",
  };

  let execution;
  try {
    execution = await runReviewerOnSnapshot({ snapshotRoot, prompt, selection });
  } catch (error) {
    result.status = "infrastructure_failed";
    result.error = error instanceof Error ? error.message : String(error);
    return result;
  }
  let totalLatencyMs = execution.latencyMs;
  result.latencyMs = totalLatencyMs;
  if (execution.stats?.tokens) {
    result.tokens = execution.stats.tokens;
    result.cost = execution.stats.cost;
  }
  result.rawOutput = execution.text;

  let parsed;
  try {
    parsed = parseReviewerChildOutput(execution.text);
  } catch {
    // Local small models sometimes miss the strict schema on the first try:
    // one corrective retry is adjudicated before declaring contract_failed.
    result.firstOutputInvalid = true;
    try {
      execution = await runReviewerOnSnapshot({
        snapshotRoot,
        prompt: `${prompt}\n\n${REVIEWER_CONTRACT_RETRY_SUFFIX}`,
        selection,
      });
      result.retried = true;
      totalLatencyMs += execution.latencyMs;
      result.latencyMs = totalLatencyMs;
      result.rawOutput = execution.text;
      parsed = parseReviewerChildOutput(execution.text);
    } catch (error) {
      result.status = "contract_failed";
      result.error = error instanceof Error ? error.message : String(error);
      return result;
    }
  }

  const echoFailures = [];
  if (parsed.scope.sourceSnapshotId !== sourceSnapshotId) {
    echoFailures.push("output scope.sourceSnapshotId does not match the reviewed snapshot");
  }
  if (!reviewerObjectivesEquivalent(objective, parsed.scope.objective)) {
    echoFailures.push("output scope.objective does not preserve the review objective");
  }
  try {
    await validateReviewerFindingLocations(snapshotRoot, parsed.findings);
  } catch (error) {
    echoFailures.push(error instanceof Error ? error.message : String(error));
  }
  if (echoFailures.length > 0) {
    result.status = "contract_failed";
    result.error = echoFailures.join("; ");
    return result;
  }

  result.findings = parsed.findings;
  result.unsupportedHypotheses = parsed.unsupportedHypotheses;
  result.limitations = parsed.limitations;
  result.summary = parsed.summary;

  const outcome = evaluateTierMOutcome({
    kind: manifest.kind,
    oracle: manifest.oracle,
    findings: parsed.findings,
    baselineCompared,
    unsupportedCount: parsed.unsupportedHypotheses.length,
  });
  result.status = "evaluated";
  result.evaluation = outcome;
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.check) {
    console.log(JSON.stringify({ ok: true, mode: "rev017-tier-m-runner-check" }));
    return;
  }
  if (!args.fixtures || !args.out) throw new Error("missing required --fixtures and --out");

  const fixturesRoot = resolve(args.fixtures);
  const outRoot = resolve(args.out);
  await mkdir(outRoot, { recursive: true });
  const workRoot = join("/tmp", `rev017-tier-m-${process.pid}`);
  await mkdir(workRoot, { recursive: true });

  const startedAt = new Date().toISOString();
  const selection = resolveModel();
  const fixtureIds = (await readdir(fixturesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("fixture-"))
    .map((entry) => entry.name)
    .sort();

  const fixtures = [];
  const reportPath = join(outRoot, "rev017-tier-m-report.json");
  let runnerError;
  const writeProgress = async ({ complete, final = false, modelServerCleanup }) => {
    const report = {
      schemaVersion: 1,
      kind: "rev017-tier-m-evaluation-proof",
      proofScope:
        "productive-reviewer-configuration proof — same configuration/behavior as the productive reviewer child (system prompt, confined read-only tools, strict output contract, single-shot bundle prompt), not the Electron end-to-end invocation path (which depends on the Linux package, later lane); strict snapshots use Lane V git seeding parity: committed baseline, dirty candidate, staged notes.txt, and untracked file untracked.txt",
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
          "local quantized model served by pinned llama.cpp llama-server on loopback inside the container — no API keys, no external provider",
        fallback: "none — exact model required, any substitution is impossible by construction",
        qualityScope:
          "evidence measures the behavior of this specific small local model; it proves the model-in-loop plumbing and chain behavior, not frontier-model review quality",
      },
      networkDecision:
        "container runs with --network none: the model is local on loopback, so the previous egress relaxation is reverted — containment is strictly stronger than the API-key design; all other containment (read-only rootfs, cap-drop ALL, no-new-privileges, user 1000:1000) is retained",
      modelServerCleanup,
      runnerError,
      fixtures,
      outcome: rev017TierMOutcome(fixtures, {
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
      let fixtureResult;
      try {
        fixtureResult = await evaluateFixture({
          fixtureDir: join(fixturesRoot, fixtureId),
          selection,
          workRoot,
        });
      } catch (error) {
        fixtureResult = {
          fixtureId,
          status: "infrastructure_failed",
          error: error instanceof Error ? error.message : String(error),
        };
      }
      fixtures.push(fixtureResult);
      await writeJsonAtomic(join(outRoot, `state-${fixtureId}.json`), { result: fixtureResult });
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
  await rm(workRoot, { recursive: true, force: true });
  console.log(
    JSON.stringify({
      outcome: report.outcome.pass ? "pass" : "fail",
      evaluated: report.outcome.evaluatedCount,
      passed: report.outcome.passedCount,
    }),
  );
  if (runnerError || !report.outcome.pass) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
