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
const RUN_TIMEOUT_MS = 45 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 2 * 60 * 1000;
const RUN_TIMEOUT_DERIVATION =
  "harness-only per-fixture bound: the productive local publication timeout is 40 minutes to cover the pinned 14B worst case of two generations under corrective retry plus capture/publication overhead. The outer timeout must exceed that inner productive bound plus boot/snapshot overhead, so the recalibrated per-fixture harness bound is 45 minutes; this is not a product criterion.";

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

function isExemptCodegraphCachePath(path) {
  return path === ".codegraph" || path.startsWith(".codegraph/");
}

function scanWorkspaceFiles(root) {
  const hash = createHash("sha256");
  const files = {};
  const exemptFiles = {};
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        const bytes = readFileSync(path);
        const fingerprintPath = path.slice(root.length);
        const displayPath = fingerprintPath.replace(/^\/+/, "");
        const record = {
          sha256: createHash("sha256").update(bytes).digest("hex"),
          sizeBytes: bytes.length,
        };
        if (isExemptCodegraphCachePath(displayPath)) {
          exemptFiles[displayPath] = record;
        } else {
          hash.update(fingerprintPath);
          hash.update(bytes);
          files[displayPath] = record;
        }
      }
    }
  };
  visit(root);
  return { fingerprint: hash.digest("hex"), files, exemptFiles };
}

function workspaceIndexEntries(workspace) {
  const output = git(workspace, ["ls-files", "--stage", "-z"]);
  const entries = {};
  for (const record of output.split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, objectId, stage] = record.slice(0, tab).split(" ");
    entries[record.slice(tab + 1)] = { mode, objectId, stage };
  }
  return entries;
}

function captureWorkspaceState(workspace) {
  const scan = scanWorkspaceFiles(workspace);
  return {
    fileFingerprint: scan.fingerprint,
    files: scan.files,
    exemptFiles: scan.exemptFiles,
    head: git(workspace, ["rev-parse", "HEAD"]),
    indexTree: git(workspace, ["write-tree"]),
    indexEntries: workspaceIndexEntries(workspace),
  };
}

function compareRecordMaps(before, after) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [path, value] of Object.entries(after)) {
    if (!(path in before)) {
      added.push({ path, after: value });
    } else if (JSON.stringify(before[path]) !== JSON.stringify(value)) {
      changed.push({ path, before: before[path], after: value });
    }
  }
  for (const [path, value] of Object.entries(before)) {
    if (!(path in after)) removed.push({ path, before: value });
  }
  return { added, removed, changed };
}

function previewPaths(paths) {
  const preview = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${preview}, +${paths.length - 5} more` : preview;
}

function compareWorkspaceStates(before, after) {
  const files = compareRecordMaps(before.files, after.files);
  const exemptFiles = compareRecordMaps(before.exemptFiles, after.exemptFiles);
  const indexEntries = compareRecordMaps(before.indexEntries, after.indexEntries);
  const headChanged = before.head !== after.head;
  const indexTreeChanged = before.indexTree !== after.indexTree;
  const fileFingerprintChanged = before.fileFingerprint !== after.fileFingerprint;
  const parts = [];
  if (files.added.length > 0) {
    parts.push(`worktree files added: ${previewPaths(files.added.map((entry) => entry.path))}`);
  }
  if (files.removed.length > 0) {
    parts.push(`worktree files removed: ${previewPaths(files.removed.map((entry) => entry.path))}`);
  }
  if (files.changed.length > 0) {
    parts.push(
      `worktree file contents changed: ${previewPaths(files.changed.map((entry) => entry.path))}`,
    );
  }
  if (headChanged) parts.push(`HEAD changed: ${before.head} -> ${after.head}`);
  if (indexTreeChanged) {
    parts.push(`index tree changed: ${before.indexTree} -> ${after.indexTree}`);
  }
  if (indexEntries.added.length > 0) {
    parts.push(
      `index entries added: ${previewPaths(indexEntries.added.map((entry) => entry.path))}`,
    );
  }
  if (indexEntries.removed.length > 0) {
    parts.push(
      `index entries removed: ${previewPaths(indexEntries.removed.map((entry) => entry.path))}`,
    );
  }
  if (indexEntries.changed.length > 0) {
    parts.push(
      `index entries changed: ${previewPaths(indexEntries.changed.map((entry) => entry.path))}`,
    );
  }
  return {
    changed: fileFingerprintChanged || headChanged || indexTreeChanged,
    summary: parts.join("; ") || "mutation component unidentified",
    fileFingerprint: {
      before: before.fileFingerprint,
      after: after.fileFingerprint,
      changed: fileFingerprintChanged,
    },
    files,
    exemptFiles,
    git: {
      head: { before: before.head, after: after.head, changed: headChanged },
      indexTree: {
        before: before.indexTree,
        after: after.indexTree,
        changed: indexTreeChanged,
      },
      indexEntries,
    },
  };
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
  const workspaceStateBefore = captureWorkspaceState(workspace);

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
  const workspaceStateAfterRun = captureWorkspaceState(workspace);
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

  const workspaceStateAfterVerify = captureWorkspaceState(workspace);
  const workspaceMutation = compareWorkspaceStates(workspaceStateBefore, workspaceStateAfterVerify);
  if (workspaceMutation.changed) {
    const runPhaseMutation = compareWorkspaceStates(workspaceStateBefore, workspaceStateAfterRun);
    const verifyPhaseMutation = compareWorkspaceStates(
      workspaceStateAfterRun,
      workspaceStateAfterVerify,
    );
    const exemptObservedPaths = [
      ...new Set([
        ...Object.keys(workspaceStateBefore.exemptFiles),
        ...Object.keys(workspaceStateAfterRun.exemptFiles),
        ...Object.keys(workspaceStateAfterVerify.exemptFiles),
      ]),
    ].sort();
    writeJson(join(fixtureOut, "workspace-mutation-report.json"), {
      schemaVersion: 1,
      kind: "packaged-review-smoke-workspace-mutation",
      fixtureId,
      observedAfter: "run and cross-process verify phases",
      measurementSemantics: {
        worktree:
          "recursive regular-file path and content comparison outside .git; file metadata, symlinks with no regular-file replacement, and .git internals are excluded; exactly the .codegraph/ path prefix is enumerated separately as exempt product-managed cache and excluded from the fail-closed fingerprint",
        head: "git rev-parse HEAD before and after the packaged run/verify phases",
        index:
          "git write-tree before and after, with git ls-files --stage -z recorded as path-level diagnostics; stat-cache-only refreshes do not change the tree or these entries",
        exemptions:
          "exactly .codegraph/ is exempt because it is intentional product-managed derived cache, gitignored and written by workspace-select independently of review; every other path remains fail-closed",
        excluded:
          "git object database growth, refs other than HEAD, and .git/index stat-cache-only rewrites are not treated as workspace mutation by this harness gate",
      },
      exemptionReport: {
        policy: "exact path prefix .codegraph/ only",
        observedExemptPaths: exemptObservedPaths,
        exemptedMutation: workspaceMutation.exemptFiles,
        nonExemptMutation: workspaceMutation.files,
      },
      phaseAttribution: {
        duringRun: {
          changed: runPhaseMutation.changed,
          summary: runPhaseMutation.summary,
          mutation: runPhaseMutation,
        },
        duringVerify: {
          changed: verifyPhaseMutation.changed,
          summary: verifyPhaseMutation.summary,
          mutation: verifyPhaseMutation,
        },
      },
      before: workspaceStateBefore,
      afterRun: workspaceStateAfterRun,
      afterVerify: workspaceStateAfterVerify,
      mutation: workspaceMutation,
    });
    throw new Error(
      `${fixtureId} fixture workspace was mutated: ${workspaceMutation.summary}; run phase: ${runPhaseMutation.summary}; verify phase: ${verifyPhaseMutation.summary}; details in ${fixtureId}/workspace-mutation-report.json`,
    );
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
