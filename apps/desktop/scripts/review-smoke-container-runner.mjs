#!/usr/bin/env node

// Lane V in-container runner: executes the installed packaged app against the
// pinned local model for the introduced-defect and valid-change REV-017
// fixtures. The outer Kiri orchestrator supplies containment; this runner is
// intentionally container-scoped and does not claim systemd/cgroup evidence.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { LOCAL_SERVER_PORT, startLocalModelServer } from "./rev-local-model.mjs";

const FIXTURES = ["fixture-introduced-defect", "fixture-valid-change"];
const MODEL_PORT = LOCAL_SERVER_PORT;
const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 2 * 60 * 1000;
const RUN_TIMEOUT_DERIVATION =
  "harness-only per-fixture bound: the productive local publication timeout is 25 minutes, and the outer timeout must be at least that product bound plus boot/capture overhead. The measured strict 14B introduced-defect generation was about 16.1 minutes before packaged-app overhead, so the former 15 minute harness timeout would measure the harness rather than the product; the recalibrated bound is 30 minutes.";

function envRequired(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function git(workspace, args) {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
}

function copyFixture(fixtureRoot, workspace) {
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "test"), { recursive: true });
  for (const rel of ["src/store.mjs", "test/persist.test.mjs", "run.mjs"]) {
    copyFileSync(join(fixtureRoot, "baseline", rel), join(workspace, rel));
  }
  git(workspace, ["init", "-q"]);
  git(workspace, ["config", "user.email", "fixture@example.test"]);
  git(workspace, ["config", "user.name", "fixture"]);
  git(workspace, ["config", "core.autocrlf", "false"]);
  git(workspace, ["add", "."]);
  git(workspace, ["commit", "-q", "-m", "baseline"]);
  copyFileSync(join(fixtureRoot, "candidate", "src/store.mjs"), join(workspace, "src/store.mjs"));
  writeFileSync(join(workspace, "notes.txt"), "staged addition\n");
  git(workspace, ["add", "notes.txt"]);
  writeFileSync(join(workspace, "untracked.txt"), "untracked content\n");
}

function workspaceFingerprint(root) {
  const hash = createHash("sha256");
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        hash.update(path.slice(root.length));
        hash.update(readFileSync(path));
      }
    }
  };
  visit(root);
  return hash.digest("hex");
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFile(path, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${label}: ${path}`);
}

async function waitForHashChange(path, before, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path) && sha256Text(readFileSync(path, "utf8")) !== before) return;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${label}: ${path}`);
}

function launchPackagedApp({ home, workspace, reportPath, phase, fixtureManifest, model }) {
  const child = spawn("dbus-run-session", ["--", "xvfb-run", "-a", "/usr/bin/modus"], {
    detached: true,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      MODUS_REVIEW_SMOKE_PROBE: "1",
      MODUS_REVIEW_SMOKE_PROVIDER: "local",
      MODUS_REVIEW_SMOKE_PHASE: phase,
      MODUS_REVIEW_SMOKE_WORKSPACE: workspace,
      MODUS_REVIEW_SMOKE_REPORT: reportPath,
      MODUS_REVIEW_SMOKE_MODEL_ENDPOINT: `http://127.0.0.1:${MODEL_PORT}/v1`,
      MODUS_REVIEW_SMOKE_MODEL_ID: model.modelId,
      MODUS_REVIEW_SMOKE_MODEL_REPO: model.modelRepo,
      MODUS_REVIEW_SMOKE_MODEL_FILE: model.modelFile,
      MODUS_REVIEW_SMOKE_MODEL_SHA256: model.modelSha256,
      MODUS_REVIEW_SMOKE_FIXTURE_MANIFEST: fixtureManifest,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout = `${stdout}${chunk}`.slice(-12000);
  });
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-12000);
  });
  return { child, logs: () => ({ stdout, stderr }) };
}

async function stopProcessGroup(child) {
  if (child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return;
    await sleep(100);
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

function validateRunReport(report) {
  const requiredPhases = [
    "boot",
    "modelConfigured",
    "originSeeded",
    "admission",
    "snapshotPersisted",
    "bundleValidated",
    "snapshotContentDirectory",
    "executionStarted",
    "reviewerOutputCollected",
    "verdictEvaluated",
    "captureImported",
    "executionSettled",
    "published",
    "readyForCrossProcessVerify",
  ];
  const missing = requiredPhases.filter((phase) => !(phase in (report.phases ?? {})));
  const failedChecks = (report.checks ?? [])
    .filter((check) => !check.pass)
    .map((check) => check.name);
  if (report.outcome !== "pass") {
    const detail = [
      report.error ?? report.outcome,
      failedChecks.length > 0 ? `failed checks: ${failedChecks.join(",")}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    throw new Error(`run report outcome is not pass: ${detail}`);
  }
  if (missing.length > 0) throw new Error(`run report missing phases: ${missing.join(",")}`);
  if (failedChecks.length > 0)
    throw new Error(`run report failed checks: ${failedChecks.join(",")}`);
  if (report.provider?.kind !== "local" || report.provider?.gguf !== true) {
    throw new Error("run report does not declare the pinned local GGUF provider");
  }
  if (report.invocation?.transport !== "renderer_or_host_to_sidecar_websocket_rpc_dispatch") {
    throw new Error("run report does not evidence the real websocket RPC transport");
  }
  if (report.phases?.verdictEvaluated?.pass !== true) {
    throw new Error("strict REV-017 verdict evaluation did not pass");
  }
}

function validateFinalReport(report) {
  const failedChecks = (report.checks ?? [])
    .filter((check) => !check.pass)
    .map((check) => check.name);
  if (report.outcome !== "pass") {
    const detail = [
      report.error ?? report.outcome,
      failedChecks.length > 0 ? `failed checks: ${failedChecks.join(",")}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    throw new Error(`final report outcome is not pass: ${detail}`);
  }
  if (!("crossProcessReopenVerified" in (report.phases ?? {}))) {
    throw new Error("final report lacks cross-process reopening verification");
  }
  if (failedChecks.length > 0) {
    throw new Error(`final report failed checks: ${failedChecks.join(",")}`);
  }
}

function runnerAndAncestorPids() {
  const excluded = new Set([process.pid]);
  let pid = process.ppid;
  while (Number.isInteger(pid) && pid > 1 && !excluded.has(pid)) {
    excluded.add(pid);
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const afterCommand = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const parentPid = Number(afterCommand[1]);
      if (!Number.isInteger(parentPid) || parentPid <= 1) break;
      pid = parentPid;
    } catch {
      break;
    }
  }
  return excluded;
}

function orphanProcesses() {
  try {
    const excluded = runnerAndAncestorPids();
    return execFileSync("pgrep", ["-af", "/usr/lib/Modus|/usr/bin/modus"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split("\n")
      .filter((line) => line && !excluded.has(Number.parseInt(line, 10)))
      .join("\n");
  } catch {
    return "";
  }
}

async function runFixture({ fixtureId, fixturesRoot, outRoot, model, runtimeRoot }) {
  const fixtureRoot = join(fixturesRoot, fixtureId);
  const manifestPath = join(fixtureRoot, "fixture.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const fixtureOut = join(outRoot, fixtureId);
  const home = join(runtimeRoot, fixtureId, "home");
  const workspace = join(home, "review-smoke-workspace");
  const reportPath = join(home, "review-smoke-report.json");
  mkdirSync(home, { recursive: true });
  copyFixture(fixtureRoot, workspace);
  const fingerprintBefore = workspaceFingerprint(workspace);
  const headBefore = git(workspace, ["rev-parse", "HEAD"]);
  const indexBefore = git(workspace, ["write-tree"]);

  const runApp = launchPackagedApp({
    home,
    workspace,
    reportPath,
    phase: "run",
    fixtureManifest: manifestPath,
    model,
  });
  try {
    await waitForFile(reportPath, RUN_TIMEOUT_MS, `${fixtureId} run report`);
  } catch (error) {
    const logs = runApp.logs();
    writeJson(join(fixtureOut, "run-launcher-log.json"), logs);
    throw error;
  } finally {
    await stopProcessGroup(runApp.child);
  }
  writeJson(join(fixtureOut, "run-launcher-log.json"), runApp.logs());
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  writeJson(join(fixtureOut, "review-smoke-run-report.json"), report);
  validateRunReport(report);
  const reportHashAfterRun = sha256Text(readFileSync(reportPath, "utf8"));

  const verifyApp = launchPackagedApp({
    home,
    workspace,
    reportPath,
    phase: "verify",
    fixtureManifest: manifestPath,
    model,
  });
  try {
    await waitForHashChange(
      reportPath,
      reportHashAfterRun,
      VERIFY_TIMEOUT_MS,
      `${fixtureId} verify report`,
    );
  } finally {
    await stopProcessGroup(verifyApp.child);
  }
  writeJson(join(fixtureOut, "verify-launcher-log.json"), verifyApp.logs());
  const finalReport = JSON.parse(readFileSync(reportPath, "utf8"));
  writeJson(join(fixtureOut, "review-smoke-verify-report.json"), finalReport);
  validateFinalReport(finalReport);

  if (
    workspaceFingerprint(workspace) !== fingerprintBefore ||
    git(workspace, ["rev-parse", "HEAD"]) !== headBefore ||
    git(workspace, ["write-tree"]) !== indexBefore
  ) {
    throw new Error(`${fixtureId} fixture workspace was mutated`);
  }

  copyFileSync(reportPath, join(fixtureOut, "review-smoke-report.json"));
  return {
    fixtureId,
    kind: manifest.kind,
    outcome: "pass",
    runId: finalReport.runId,
    resultId: finalReport.resultId,
    verdict: finalReport.phases.verdictEvaluated,
    structuredFindings: finalReport.phases.structuredFindings ?? [],
    unsupportedHypotheses: finalReport.phases.unsupportedHypotheses ?? [],
    reportFile: `${fixtureId}/review-smoke-report.json`,
  };
}

async function main() {
  const fixturesRoot = envRequired("FIXTURES_ROOT");
  const outRoot = envRequired("OUT_DIR");
  const runtimeRoot = join("/tmp", `review-smoke-${process.pid}`);
  const model = {
    path: envRequired("REV_MODEL_PATH"),
    modelId: envRequired("REV_MODEL_ID"),
    modelRepo: envRequired("REV_MODEL_REPO"),
    modelFile: envRequired("REV_MODEL_FILE"),
    modelSha256: envRequired("REV_MODEL_SHA256"),
  };
  mkdirSync(outRoot, { recursive: true });
  mkdirSync(runtimeRoot, { recursive: true });

  let llamaServer;
  let llamaStderr = "";
  try {
    llamaServer = await startLocalModelServer({ modelPath: model.path });
  } catch (error) {
    llamaStderr = error instanceof Error ? error.message : String(error);
  }

  const startedAt = new Date().toISOString();
  const fixtures = [];
  const errors = [];
  let llamaCleanup;
  try {
    if (!llamaServer) throw new Error(llamaStderr || "llama-server did not start");
    for (const fixtureId of FIXTURES) {
      try {
        fixtures.push(await runFixture({ fixtureId, fixturesRoot, outRoot, model, runtimeRoot }));
      } catch (error) {
        const failure = {
          fixtureId,
          outcome: "failed",
          error: error instanceof Error ? error.message : String(error),
        };
        fixtures.push(failure);
        errors.push(failure);
      }
    }
  } catch (error) {
    errors.push({
      kind: "infrastructure",
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    llamaCleanup = llamaServer?.stop();
  }

  const orphans = orphanProcesses();
  if (orphans) {
    errors.push({ kind: "orphans", error: orphans });
  }
  const pass =
    errors.length === 0 &&
    fixtures.length === FIXTURES.length &&
    fixtures.every((f) => f.outcome === "pass");
  const report = {
    schemaVersion: 1,
    kind: "packaged-review-smoke-proof",
    proofScope:
      "verdict-quality smoke of the installed packaged Linux app: productive review:start over websocket RPC, real pinned local GGUF reviewer, strict REV-017 evaluation, capture/publication/reopening in the package. UI click-through is not exercised; systemd/cgroup evidence belongs to Lane P and is not claimed here.",
    startedAt,
    completedAt: new Date().toISOString(),
    model: {
      provider: "review-smoke-local",
      modelId: model.modelId,
      repo: model.modelRepo,
      file: model.modelFile,
      sha256: model.modelSha256,
      serving: "pinned llama.cpp llama-server on loopback inside a network-none Kiri container",
      qualityScope:
        "evidence measures the behavior of this specific small local model in the installed package; it is not frontier-model review-quality evidence",
    },
    harnessTimeouts: {
      runTimeoutMs: RUN_TIMEOUT_MS,
      verifyTimeoutMs: VERIFY_TIMEOUT_MS,
      runTimeoutDerivation: RUN_TIMEOUT_DERIVATION,
    },
    fixtures,
    fixtureOutcome: {
      expectedFixtureCount: FIXTURES.length,
      passedCount: fixtures.filter((fixture) => fixture.outcome === "pass").length,
      failedCount: fixtures.filter((fixture) => fixture.outcome !== "pass").length,
    },
    cleanup: {
      llamaServerStop: llamaCleanup ?? { attempted: false, reason: "server did not start" },
      orphanProcesses: orphans || "none",
      orphanMeasurement:
        "the runner's own pid and parent chain are excluded as measurement artifacts; any remaining /usr/lib/Modus or /usr/bin/modus process is treated as a leak",
    },
    llamaStderr: (llamaServer?.stderr() ?? llamaStderr).slice(-1000),
    errors,
    outcome: pass ? "pass" : "fail",
  };
  writeJson(join(outRoot, "review-smoke-proof-report.json"), report);
  rmSync(runtimeRoot, { recursive: true, force: true });
  console.log(JSON.stringify({ outcome: report.outcome, fixtures: fixtures.length }));
  if (!pass) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
