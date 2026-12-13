#!/usr/bin/env node

// REV-003 consumer-convergence probe orchestrator.
//
// Reads the factual per-execution outputs of the 8 isolated probe executions
// (positive + 7 canonical negative controls), builds the factual manifest,
// invokes canonical assembly (which never executes the app and is fail-closed
// against the unchanged canonical validator), classifies the tripartite
// outcome, and ALWAYS writes consumer-convergence-ci-probe-result.json.
//
// Honest invariants enforced here:
// - the orchestrator never writes a probe result in the product's name: the
//   only product facts consumed are the result jsons the product emitted;
// - absence of a product result is infrastructure evidence, never a product
//   fact;
// - proof_pass requires: positive positive_composition_completed AND all 7
//   controls at their exact canonical statuses AND the canonical validator
//   accepting the assembled evidence document;
// - proof_failed requires a factual control_violation or factual
//   contradiction with sufficient independent evidence;
// - everything else is infrastructure_inconclusive — which never counts as
//   proof and breaks any consecutive-pass counting.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  AssemblyRejection,
  assembleConsumerConvergenceEvidence,
  canonicalControlOrder,
  expectedControlStatuses,
} from "./assemble-rev003-consumer-convergence-evidence.mjs";

const executionOrder = ["positive", ...canonicalControlOrder];

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.orch-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function readJsonIfExists(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function externalCorrelation() {
  return {
    observationRunId: process.env.GITHUB_RUN_ID ? `ci-${process.env.GITHUB_RUN_ID}` : "ci-local",
    observationAttemptId: process.env.GITHUB_RUN_ATTEMPT
      ? `ci-${process.env.GITHUB_RUN_ATTEMPT}`
      : "ci-local",
    nonProductiveCorrelationOnly: true,
    provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
  };
}

/** Collect the facts of one execution: the product-written result json (the
 * only product fact), the host-side lifecycle record, and the artifact
 * inventory the product measured. */
// Factual per-execution phase timing (Backend timeout-arithmetic
// adjudication): the smoke evidence shows a healthy execution completes in
// minutes, not 76 — so the next run must make the cause of a 76-minute
// execution diagnosable. Every span here is derived strictly from
// timestamps recorded by the product/runner; absent facts are null, never
// invented.
export function derivePhaseTimings(facts) {
  const lifecycle = facts.lifecycle ?? null;
  const parseMs = (value) => {
    const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  const timings = {
    lifecycleStartedAt: lifecycle?.startedAt ?? null,
    resultWaitFinishedAt: lifecycle?.resultWaitFinishedAt ?? null,
    resultWaitMs: typeof lifecycle?.resultWaitMs === "number" ? lifecycle.resultWaitMs : null,
    resultTimeoutMs:
      typeof lifecycle?.resultTimeoutMs === "number" ? lifecycle.resultTimeoutMs : null,
    installMs: null,
    downloadMs: null,
    readinessMs: null,
    reviewMs: null,
    diagnosticsEventCount: 0,
    diagnosticsFirstEventAt: null,
    diagnosticsLastEventAt: null,
    diagnosticsPhaseTimeline: null,
    inputMaterializationFacts: null,
  };

  // the apt transaction of the PACKAGE install is recorded as
  // packageInstallMs — a harness fact, NEVER the runtime install phase.
  // installMs derives only from runtime install-stage events below.
  const installEvidence = facts.installEvidence ?? null;
  if (installEvidence) {
    const pkgSpan = parseMs(installEvidence.finishedAt) - parseMs(installEvidence.startedAt);
    if (Number.isFinite(pkgSpan) && pkgSpan >= 0) timings.packageInstallMs = pkgSpan;
  }

  // download/install phases — the RUNTIME preparation phases (Backend
  // timeout-arithmetic adjudication), not the package/model facts:
  // download = materialization of the Kiri artifact inside THIS execution
  // (config/modus/kiri-artifacts/kiri_*.deb birth→mtime factual write
  // span; a stalled download is factually visible as a *.partial file),
  // install = the runtime install stage in the durable event record
  // (derived below once events are loaded). Absence stays null, never
  // invented.
  const writableRoot = join(facts.executionRoot ?? "", "writable");
  const inputFacts = [];
  const scanInputFile = (candidate, relBase) => {
    try {
      const stat = statSync(candidate);
      const writeSpanMs = stat.mtimeMs - stat.birthtimeMs;
      inputFacts.push({
        path: candidate.replace(`${relBase}/`, ""),
        sizeBytes: stat.size,
        birthtime: new Date(stat.birthtimeMs).toISOString(),
        mtime: new Date(stat.mtimeMs).toISOString(),
        writeSpanMs: writeSpanMs >= 0 ? writeSpanMs : null,
        partial: candidate.endsWith(".partial"),
      });
      return { size: stat.size, span: writeSpanMs, partial: candidate.endsWith(".partial") };
    } catch {
      return null;
    }
  };
  let kiriDebSpan = null;
  try {
    const kiriArtifactsDir = join(writableRoot, "config", "modus", "kiri-artifacts");
    if (existsSync(kiriArtifactsDir)) {
      for (const entry of readdirSync(kiriArtifactsDir)) {
        if (!entry.includes("kiri")) continue;
        if (!entry.endsWith(".deb") && !entry.endsWith(".partial")) continue;
        const measured = scanInputFile(join(kiriArtifactsDir, entry), facts.executionRoot);
        if (
          measured !== null &&
          !measured.partial &&
          measured.span >= 0 &&
          (kiriDebSpan === null || measured.size > kiriDebSpan.size)
        )
          kiriDebSpan = measured;
      }
    }
  } catch {
    // absence of input facts is recorded as nulls, never invented
  }
  try {
    const modelsDir = join(writableRoot, "config", "modus", "models");
    if (existsSync(modelsDir)) {
      for (const entry of readdirSync(modelsDir)) {
        for (const file of readdirSync(join(modelsDir, entry))) {
          scanInputFile(join(modelsDir, entry, file), facts.executionRoot);
        }
      }
    }
  } catch {
    // models tree optional — facts only when present
  }
  if (inputFacts.length > 0) timings.inputMaterializationFacts = inputFacts;
  if (kiriDebSpan !== null) timings.downloadMs = kiriDebSpan.span;

  // readiness/review spans — product-emitted event timestamps. Source
  // priority: (1) artifactPaths from the result when it exists; (2) the
  // artifact root on disk — CRITICAL for the timeout/no-result failure
  // mode, where artifacts may exist without any result.json pointing at
  // them.
  const artifactPaths = facts.artifactPaths ?? {};
  let diagnosticsContent = null;
  const diagnosticsKey = Object.keys(artifactPaths).find((key) => key.includes("diagnostics"));
  if (diagnosticsKey) diagnosticsContent = readJsonIfExists(artifactPaths[diagnosticsKey]);
  if (
    diagnosticsContent === null &&
    typeof facts.artifactRoot === "string" &&
    existsSync(facts.artifactRoot)
  ) {
    const diskCandidates = [];
    const scan = (dir, depth) => {
      if (depth > 2) return;
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) scan(full, depth + 1);
        else if (entry.isFile() && entry.name.includes("diagnostics")) diskCandidates.push(full);
      }
    };
    scan(facts.artifactRoot, 0);
    for (const candidate of diskCandidates.sort()) {
      const parsed = readJsonIfExists(candidate);
      if (parsed && Array.isArray(parsed.events)) {
        diagnosticsContent = parsed;
        break;
      }
    }
  }
  // Durable sqlite fallback (Backend timeout-arithmetic adjudication): in
  // the timeout/no-result failure mode the diagnostics artifacts usually do
  // not exist at all — the ONLY factual record of what the runtime did is
  // the durable kiri-runtime.sqlite (events are committed transactionally,
  // including the WAL tail). Schema facts from the product harnesses:
  // kiri_runtime_events(event_type, created_at, operation_id, payload_json).
  if (diagnosticsContent === null) {
    let sqlitePath = null;
    for (const candidate of [
      join(writableRoot, "data", "modus", "kiri-runtime.sqlite"),
      join(writableRoot, "config", "modus", "kiri-runtime.sqlite"),
    ]) {
      if (existsSync(candidate)) {
        sqlitePath = candidate;
        break;
      }
    }
    if (sqlitePath !== null) {
      try {
        const db = new DatabaseSync(sqlitePath, { readOnly: true });
        try {
          const rows = db
            .prepare(
              "select event_type, created_at, payload_json from kiri_runtime_events order by rowid",
            )
            .all();
          const events = [];
          for (const row of rows) {
            const raw = row.created_at;
            let createdAt = null;
            if (typeof raw === "number") {
              // epoch in ms or s — magnitude discriminates factually
              const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : null;
              if (ms !== null) createdAt = new Date(ms).toISOString();
            } else if (typeof raw === "string" && Number.isFinite(Date.parse(raw))) {
              createdAt = new Date(Date.parse(raw)).toISOString();
            }
            if (typeof row.event_type !== "string" || createdAt === null) continue;
            // the productive RuntimeManager shape: stage.advanced events
            // carry payload_json {from,to} — parse factually when present
            let payload = null;
            if (typeof row.payload_json === "string") {
              try {
                payload = JSON.parse(row.payload_json);
              } catch {
                payload = null;
              }
            }
            events.push({ type: row.event_type, createdAt, payload });
          }
          if (events.length > 0) diagnosticsContent = { events, durableSqliteSource: true };
        } finally {
          db.close();
        }
      } catch {
        // unreadable/incompatible sqlite — nulls recorded, never block
      }
    }
  }

  if (diagnosticsContent) {
    const events = Array.isArray(diagnosticsContent?.events) ? diagnosticsContent.events : [];
    const timed = events
      .filter((event) => typeof event?.type === "string" && parseMs(event?.createdAt) !== null)
      .map((event) => ({
        type: event.type,
        createdAt: event.createdAt,
        payload: event.payload ?? null,
      }));
    timings.diagnosticsEventCount = timed.length;
    if (timed.length > 0) {
      timings.diagnosticsFirstEventAt = timed[0].createdAt;
      timings.diagnosticsLastEventAt = timed[timed.length - 1].createdAt;
      // bounded phase timeline — the diagnostic record that makes a long
      // execution's internal phase boundaries visible post-mortem
      timings.diagnosticsPhaseTimeline = timed.slice(0, 60);
    }
    const started = timed.find((event) => event.type === "ensure_ready.started");
    const ready = timed.find((event) => event.type === "operation.ready");
    if (started && ready) {
      const span = parseMs(ready.createdAt) - parseMs(started.createdAt);
      timings.readinessMs = span >= 0 ? span : null;
    }
    // download/install phases — the productive RuntimeManager shape is
    // stage.advanced events with payload_json {from,to}: stage X is entered
    // at the event with to=X and exited at the next event with from=X.
    // Duration of a stage = exit − enter, factual only when both exist.
    // (Oracle-validated against the real smoke sqlite: download ≈1390ms
    // preflight→download until download→verify; install ≈573ms
    // verify→install until install→configure_os_engine.)
    const stageTiming = (stage) => {
      let entered = null;
      let exited = null;
      for (const event of timed) {
        if (event.type !== "stage.advanced" || !event.payload) continue;
        const { from, to } = event.payload;
        if (to === stage && entered === null) entered = parseMs(event.createdAt);
        if (from === stage && entered !== null) {
          exited = parseMs(event.createdAt);
          break;
        }
      }
      if (entered !== null && exited !== null && exited >= entered) return exited - entered;
      return null;
    };
    const downloadStageMs = stageTiming("download");
    if (downloadStageMs !== null && downloadStageMs > 0) timings.downloadMs = downloadStageMs;
    const installStageMs = stageTiming("install");
    if (installStageMs !== null) timings.installMs = installStageMs;
  }
  let traceContent = null;
  const traceKey = Object.keys(artifactPaths).find((key) => key.includes("review-trace"));
  if (traceKey) traceContent = readJsonIfExists(artifactPaths[traceKey]);
  if (
    traceContent === null &&
    typeof facts.artifactRoot === "string" &&
    existsSync(facts.artifactRoot)
  ) {
    try {
      for (const entry of readdirSync(facts.artifactRoot)) {
        if (entry.includes("review-trace")) {
          traceContent = readJsonIfExists(join(facts.artifactRoot, entry));
          break;
        }
      }
    } catch {
      // absent trace — nulls recorded
    }
  }
  if (traceContent) {
    const events = Array.isArray(traceContent?.events) ? traceContent.events : [];
    const start = events.find((event) => event?.type === "review_start_requested");
    const finish = events.find((event) => event?.type === "review_finished");
    if (
      start &&
      finish &&
      parseMs(start?.createdAt) !== null &&
      parseMs(finish?.createdAt) !== null
    ) {
      const span = parseMs(finish.createdAt) - parseMs(start.createdAt);
      timings.reviewMs = span >= 0 ? span : null;
    }
  }
  // Durable review facts (Backend timeout-arithmetic adjudication): when the
  // review dies before exporting its trace artifact, the only factual record
  // is modus.sqlite — agent_runs.started_at and
  // review_attempt_settlements.ended_at (Oracle-validated against the real
  // positive smoke). reviewMs fills only when both facts exist; a started
  // review without terminal settlement is recorded honestly as partial —
  // never invented, never left indistinguishable from never-started.
  if (timings.reviewMs === null) {
    for (const candidate of [
      join(writableRoot, "data", "modus", "modus.sqlite"),
      join(writableRoot, "config", "modus", "modus.sqlite"),
    ]) {
      if (!existsSync(candidate)) continue;
      try {
        const db = new DatabaseSync(candidate, { readOnly: true });
        try {
          const startedRow = db
            .prepare("select started_at from agent_runs order by rowid desc limit 1")
            .get();
          const settledRow = db
            .prepare("select ended_at from review_attempt_settlements order by rowid desc limit 1")
            .get();
          const normalizeSqliteTs = (raw) => {
            if (typeof raw === "number") {
              const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : null;
              return ms;
            }
            if (typeof raw === "string" && Number.isFinite(Date.parse(raw))) return Date.parse(raw);
            return null;
          };
          const startedMs = startedRow ? normalizeSqliteTs(startedRow.started_at) : null;
          const endedMs = settledRow ? normalizeSqliteTs(settledRow.ended_at) : null;
          if (startedMs !== null) {
            timings.reviewStartedAt = new Date(startedMs).toISOString();
            if (endedMs !== null && endedMs >= startedMs) {
              timings.reviewMs = endedMs - startedMs;
              timings.reviewEndedAt = new Date(endedMs).toISOString();
            } else {
              // honest partial: start observed, terminal absent — a timeout
              // during review is now distinguishable from never-started
              timings.reviewTerminalObserved = false;
            }
          }
        } finally {
          db.close();
        }
      } catch {
        // unreadable/missing tables — absence stays null, never blocks
      }
      break;
    }
  }

  return timings;
}

export function collectExecutionFacts(executionRoot) {
  const lifecycle = readJsonIfExists(join(executionRoot, "execution-lifecycle.json"));
  const resultPath = join(executionRoot, "writable", "probe-output", "result.json");
  const result = readJsonIfExists(resultPath);
  const artifactRoot = join(executionRoot, "writable", "probe-output", "artifacts");
  return {
    lifecycle,
    resultSeen: result !== null,
    result,
    artifactRoot,
    artifactPaths: result?.artifactPaths ?? {},
    artifactMeasurements: result?.artifactMeasurements ?? {},
    resultPath,
    artifactRootExists: existsSync(artifactRoot),
    readabilityNormalization: readJsonIfExists(
      join(executionRoot, "readability-normalization.json"),
    ),
  };
}

export function buildProbeManifest(input) {
  const { rawRoot } = input;
  const executions = {};
  for (const name of executionOrder) {
    const executionRoot = join(rawRoot, "executions", name);
    executions[name] = { executionRoot, ...collectExecutionFacts(executionRoot) };
  }

  const positive = executions.positive;
  const controls = canonicalControlOrder.map((kind) => {
    const facts = executions[kind];
    return {
      kind,
      artifactRoot: facts.artifactRoot,
      artifactPaths: facts.artifactPaths,
      artifactMeasurements: facts.artifactMeasurements,
      resultSeen: facts.resultSeen,
      result: facts.result,
    };
  });

  // Backend adjudication (Interpretation A): the canonical runId/attemptId
  // are the probe-side identity of THIS measurement execution — generated
  // factually by the orchestrator, unique, registered in the manifest, stable
  // within the execution. GitHub CI identity belongs ONLY in
  // externalCorrelation. Rationale: one canonical document covers positive +
  // 7 controls, each with their own productive review runs — no single
  // productive runId could represent them.
  const measurementEntropy = `${Date.now().toString(36)}-${process.pid.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    rawArtifactRoot: rawRoot,
    runId: `probe-run-${measurementEntropy}`,
    attemptId: "probe-attempt-1",
    externalCorrelation: externalCorrelation(),
    packagedInstallEvidencePath: join(rawRoot, "packaged-install-evidence.json"),
    positive: {
      artifactRoot: positive.artifactRoot,
      artifactPaths: positive.artifactPaths,
      artifactMeasurements: positive.artifactMeasurements,
      resultSeen: positive.resultSeen,
      result: positive.result,
    },
    controls,
    executions,
  };
}

/**
 * Immutable-input retention/deduplication (Backend-adjudicated policy):
 *
 * Large runtime payload inputs (ONNX weights, runtime binaries) are byte-
 * identical across all 8 isolated executions; keeping 8 copies would make the
 * raw artifact hundreds of MiB. Policy:
 *
 * 1. BEFORE any exclusion, every candidate input is measured factually per
 *    execution: path, sha256, sizeBytes — measured on the real file present,
 *    never assumed from a pin.
 * 2. Exactly ONE physical copy of each distinct digest is retained at
 *    `<rawRoot>/immutable-inputs/<digest>/<basename>`; the duplicates are
 *    removed and reference the retained copy by digest.
 * 3. Dynamic/causal evidence is NEVER deduplicated: anything under
 *    probe-output, sqlite state, logs, and json artifacts is excluded from
 *    candidacy by construction, and only files >= 1 MiB identical across at
 *    least two executions qualify.
 * 4. The exact list of excluded paths per execution is recorded here.
 * 5. A path that is large in multiple executions but whose digests DIFFER is
 *    an integrity violation: input bytes that should be immutable diverged —
 *    classified as infrastructure_inconclusive of integrity (never pass,
 *    never proof_failed without causal product evidence).
 */
const immutableInputMinBytes = 1_048_576;
// WHITELIST, never blacklist: only paths factually inside the pinned Kiri
// runtime installation payload qualify as immutable inputs (model/runtime
// binaries distributed byte-identically across executions). Anything else —
// shader caches, execution caches, dynamic state — is never a candidate no
// matter how large: identical bytes do not prove immutability and divergent
// cache bytes are not integrity violations.
// Factual whitelist of the REAL pinned immutable inputs, verified against
// the packaged execution layout (never a blacklist):
// - the controlled model payload: config/modus/models/<model>/ (model.onnx,
//   tokenizer.json — immutable despite the .json extension);
// - the pinned Kiri runtime artifact: config/modus/kiri-artifacts/kiri_*.deb;
// - the runtime installation payload tree when present (kiri-runtime/).
// kiri-artifacts/rev003-evidence is DYNAMIC evidence and never matches.
// Exact immutable FILES only — never directory-wide: the productive
// downloader preserves *.partial resume files inside the model tree, and
// those are dynamic/causal evidence of failure/cancellation, never immutable
// input. The kiri-runtime arm was removed: no proven real layout exists, and
// a fictitious broad whitelist is worse than none.
const immutableInputWhitelist =
  /(^|\/)config\/modus\/models\/[^/]+\/(model\.onnx|tokenizer\.json)$|(^|\/)config\/modus\/kiri-artifacts\/kiri_[^/]*\.deb$/;
const dynamicEvidenceExclusion =
  /probe-output|rev003-evidence|\.partial$|\.(sqlite|sqlite3|db|db-wal|db-shm|log|md)(-wal|-shm)?$/i;

function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function measureImmutableInputs(manifest, rawRoot) {
  const registry = {
    policy:
      "fail-closed deduplication of immutable inputs: measured before exclusion; one physical copy per distinct digest; dynamic/causal evidence (probe-output, sqlite, logs, json) never deduplicated; digest divergence at the same path across executions is an integrity violation classified as infrastructure_inconclusive",
    candidates: [],
    excludedPathsByExecution: {},
    integrityViolations: [],
    retainedCopies: [],
  };

  // Collect large non-dynamic files per execution.
  const perExecution = {};
  for (const name of executionOrder) {
    const writable = join(rawRoot, "executions", name, "writable");
    if (!existsSync(writable)) continue;
    const files = walkFiles(writable).filter((file) => {
      const relative = file.slice(writable.length + 1);
      // whitelist exact: only pinned runtime-installation payload paths
      if (!immutableInputWhitelist.test(relative)) return false;
      if (dynamicEvidenceExclusion.test(relative)) return false;
      try {
        return statSync(file).size >= immutableInputMinBytes;
      } catch {
        return false;
      }
    });
    perExecution[name] = files.map((file) => ({
      path: file,
      relative: file.slice(writable.length + 1),
      sha256: sha256File(file),
      sizeBytes: statSync(file).size,
    }));
  }

  // Group by relative path: the same logical input across executions.
  const byRelative = new Map();
  for (const [name, files] of Object.entries(perExecution)) {
    for (const file of files) {
      if (!byRelative.has(file.relative)) byRelative.set(file.relative, []);
      byRelative.get(file.relative).push({ execution: name, ...file });
    }
  }

  const digestCounts = new Map();
  for (const files of Object.values(perExecution))
    for (const file of files)
      digestCounts.set(file.sha256, (digestCounts.get(file.sha256) ?? 0) + 1);

  for (const [relative, instances] of byRelative) {
    if (instances.length < 2) {
      // unique to one execution — potentially dynamic evidence; retained in place.
      continue;
    }
    const digests = new Set(instances.map((instance) => instance.sha256));
    if (digests.size > 1) {
      registry.integrityViolations.push({
        relativePath: relative,
        detail: `input present in ${instances.length} executions with ${digests.size} distinct digests — immutable input bytes diverged`,
        instances: instances.map((instance) => ({
          execution: instance.execution,
          sha256: instance.sha256,
          sizeBytes: instance.sizeBytes,
        })),
      });
      continue;
    }
    // identical immutable input — dedupe: one physical copy retained.
    const digest = instances[0].sha256;
    const retainedName = `${relative.split("/").pop()}`;
    const retainedPath = join(rawRoot, "immutable-inputs", digest, retainedName);
    registry.candidates.push({
      relativePath: relative,
      sha256: digest,
      sizeBytes: instances[0].sizeBytes,
      provenance: `pinned kiri-runtime installation payload measured factually at executions ${instances.map((instance) => instance.execution).join("+")} path ${relative}`,
      instances: instances.map((instance) => ({
        execution: instance.execution,
        path: instance.path,
        sha256: instance.sha256,
        sizeBytes: instance.sizeBytes,
      })),
      retainedCopy: retainedPath,
      copiesRemoved: instances.map((instance) => instance.path),
    });
  }
  return registry;
}

/** Execute the deduplication exactly as recorded in the registry — AFTER the
 * manifest documenting every measurement has been written. Never touches
 * dynamic evidence; failure leaves files in place (upload merely larger). */
export function executeImmutableInputDeduplication(registry) {
  registry.excludedPathsByExecution = {};
  for (const candidate of registry.candidates) {
    try {
      const firstInstance = candidate.instances[0].path;
      mkdirSync(dirname(candidate.retainedCopy), { recursive: true });
      if (!existsSync(candidate.retainedCopy)) copyFileSync(firstInstance, candidate.retainedCopy);
      // verify the retained copy matches the measured digest before removing
      const retainedDigest = sha256File(candidate.retainedCopy);
      if (retainedDigest !== candidate.sha256) {
        candidate.copyError = `retained copy digest mismatch — copies left in place`;
        continue;
      }
      const removed = [];
      for (const path of candidate.copiesRemoved) {
        try {
          unlinkSync(path);
          removed.push(path);
        } catch {
          // leave in place — honest, merely larger upload
        }
      }
      candidate.excludedPaths = removed;
      for (const instance of candidate.instances) {
        if (!registry.excludedPathsByExecution[instance.execution])
          registry.excludedPathsByExecution[instance.execution] = [];
        if (removed.includes(instance.path))
          registry.excludedPathsByExecution[instance.execution].push(instance.path);
      }
    } catch (error) {
      candidate.copyError = error instanceof Error ? error.message : String(error);
    }
  }
  return registry;
}

/** Validate the factual violation artifact of one control: it must exist
 * inside the execution artifact root (realpath containment), be parseable,
 * record observedStatus exactly "control_violation", and carry a structured
 * non-empty violations list. Anything less is measurement infrastructure
 * incompleteness — NEVER product-defect evidence. */
export function validateViolationArtifactEvidence(manifest, kind) {
  const facts = manifest.executions?.[kind];
  if (!facts) return { valid: false, reason: "execution facts missing" };
  const artifactName = `${kind}-control.json`;
  const artifactPath = facts.artifactPaths?.[artifactName];
  if (typeof artifactPath !== "string" || artifactPath.length === 0)
    return { valid: false, reason: "violation artifact path absent" };
  const root = facts.artifactRoot;
  try {
    // fs imports are module-level in this file
    const rootReal = realpathSync(root);
    const fullReal = realpathSync(artifactPath);
    if (fullReal !== rootReal && !fullReal.startsWith(`${rootReal}/`))
      return { valid: false, reason: "violation artifact escapes its execution root" };
    if (!existsSync(fullReal)) return { valid: false, reason: "violation artifact missing" };
    const parsed = JSON.parse(readFileSync(fullReal, "utf8"));
    if (parsed.observedStatus !== "control_violation")
      return {
        valid: false,
        reason: `artifact observedStatus ${JSON.stringify(parsed.observedStatus)} is not exactly control_violation`,
      };
    if (!Array.isArray(parsed.violations) || parsed.violations.length === 0)
      return { valid: false, reason: "artifact carries no structured violations list" };
    if (
      !parsed.violations.every((violation) => typeof violation === "string" && violation.length > 0)
    )
      return { valid: false, reason: "violations list is not structured factual strings" };
    return { valid: true, violations: parsed.violations };
  } catch (error) {
    return {
      valid: false,
      reason: `violation artifact unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Tripartite classification over the factual manifest and assembly outcome. */
export function classifyProofOutcome(input) {
  const { manifest, assembly } = input;
  const executions = manifest.executions;

  const positiveResult = executions.positive.result;
  const positiveCompleted =
    executions.positive.resultSeen === true &&
    positiveResult?.proofOutcome === "positive_composition_completed_non_probatory";

  const controlStates = canonicalControlOrder.map((kind) => {
    const facts = executions[kind];
    const result = facts.result;
    return {
      kind,
      resultSeen: facts.resultSeen,
      proofOutcome: result?.proofOutcome ?? null,
      // The product reports `<status>_non_probatory` for observed controls;
      // strip the honest suffix to compare canonical statuses.
      canonicalObserved:
        typeof result?.proofOutcome === "string"
          ? result.proofOutcome.replace(/_non_probatory$/, "")
          : null,
      violation:
        typeof result?.proofOutcome === "string" &&
        result.proofOutcome.replace(/_non_probatory$/, "") === "control_violation",
    };
  });

  const violations = controlStates.filter((state) => state.violation);
  const missingResults = [
    ...(executions.positive.resultSeen ? [] : ["positive"]),
    ...controlStates.filter((state) => !state.resultSeen).map((state) => state.kind),
  ];
  const allControlsCanonical = controlStates.every(
    (state) => state.canonicalObserved === expectedControlStatuses[state.kind],
  );
  const assemblyAccepted = assembly?.assembled === true;

  const coverageCompleteForFailure = missingResults.length === 0;
  // proof_failed requires sufficient INDEPENDENT violation evidence: the
  // factual violation artifact of each violating control must exist inside
  // its execution root, be parseable, record observedStatus exactly
  // "control_violation" and carry a structured violations list. A claimed
  // violation whose artifact is missing/corrupt/incomplete is measurement
  // infrastructure incompleteness — NEVER product-defect evidence.
  if (violations.length > 0 && violations.every((state) => state.resultSeen)) {
    const artifactChecks = violations.map((state) => ({
      kind: state.kind,
      check: validateViolationArtifactEvidence(manifest, state.kind),
    }));
    if (artifactChecks.every((entry) => entry.check.valid)) {
      return {
        proofOutcome: "proof_failed",
        reason: `control violation factually evidenced in: ${violations.map((state) => state.kind).join(", ")}`,
        controlStates,
      };
    }
    const invalid = artifactChecks.filter((entry) => !entry.check.valid);
    return {
      proofOutcome: "infrastructure_inconclusive",
      reason: `violation claimed but factual artifact invalid (${invalid.map((entry) => `${entry.kind}: ${entry.check.reason}`).join("; ")}) — measurement incompleteness is never product-defect evidence`,
      controlStates,
    };
  }
  // Backend adjudication: canonical contradiction (contract/correlation
  // contradicted by the artifacts themselves) with COMPLETE coverage is
  // proof_failed — it is causal factual evidence about the product. Host-side
  // integrity ambiguity (hash mismatch, containment escape) is NEVER
  // proof_failed: measurement integrity uncertainty is not product evidence;
  // recurrence across executions is a harness-compromise signal for its own
  // investigation. Missing/incomplete coverage is always inconclusive.
  if (
    assembly?.assembled === false &&
    assembly.category === "canonical_contradiction" &&
    coverageCompleteForFailure
  ) {
    return {
      proofOutcome: "proof_failed",
      reason: `canonical contradiction with complete artifact coverage: ${assembly.reason}`,
      controlStates,
    };
  }

  // Immutable-input integrity: digest divergence at the same logical input
  // path across executions is measurement-integrity ambiguity — never a pass
  // (and never proof_failed without causal product evidence).
  const integrityViolations = manifest.immutableInputRetention?.integrityViolations ?? [];
  const integrityAmbiguous = integrityViolations.length > 0;

  // Readability normalization chain (B10): the nobody execution's evidence
  // is only independently revalidatable when the normalization artifact
  // exists, records the factual lifecycle condition, and chmodExitStatus is
  // zero when normalization was permitted. Missing/failed normalization of
  // preparation_blocked evidence blocks any pass — never proof_failed
  // material, always measurement-infrastructure incompleteness.
  const blockedNorm = executions.preparation_blocked?.readabilityNormalization ?? null;
  // Strict factual requirements (Backend adjudication): normalization must
  // have been FACTUALLY permitted (result written + process group terminated
  // — never normalize a possibly-active measurement object) AND successful,
  // and the artifact must carry the complete factual record. Any incompleteness
  // blocks pass — measurement-infrastructure incompleteness, never proof_failed.
  const requiredNormalizationFields = [
    "rootPath",
    "exactCommand",
    "originalModesSha256",
    "normalizedAt",
    "mechanism",
  ];
  const missingNormFields =
    blockedNorm && typeof blockedNorm === "object"
      ? requiredNormalizationFields.filter(
          (field) =>
            blockedNorm[field] === undefined ||
            blockedNorm[field] === null ||
            blockedNorm[field] === "",
        )
      : requiredNormalizationFields;
  const readabilityChainValid =
    blockedNorm !== null &&
    typeof blockedNorm === "object" &&
    blockedNorm.kind === "rev003-readability-normalization" &&
    blockedNorm.normalizationPermitted === true &&
    blockedNorm.chmodExitStatus === 0 &&
    missingNormFields.length === 0;

  if (
    positiveCompleted &&
    allControlsCanonical &&
    missingResults.length === 0 &&
    assemblyAccepted &&
    !integrityAmbiguous &&
    readabilityChainValid
  ) {
    return {
      proofOutcome: "proof_pass",
      reason:
        "positive composition completed and all 7 canonical controls observed exactly, with canonical validation accepting the assembled evidence",
      controlStates,
    };
  }

  const gaps = [];
  if (!readabilityChainValid)
    gaps.push(
      `preparation_blocked readability normalization missing/incomplete/failed/not-permitted (artifact present: ${blockedNorm !== null}, permitted: ${blockedNorm?.normalizationPermitted ?? "n/a"}, chmodExitStatus: ${blockedNorm?.chmodExitStatus ?? "n/a"}, missing fields: ${missingNormFields.join(",") || "none"}) — evidence not independently revalidatable`,
    );
  if (integrityAmbiguous)
    gaps.push(
      `immutable input integrity violations: ${integrityViolations.map((v) => v.relativePath).join(", ")} — host-side integrity ambiguity, never pass nor proof_failed without causal product evidence`,
    );
  if (missingResults.length > 0)
    gaps.push(`product results missing for: ${missingResults.join(", ")}`);
  if (!positiveCompleted && executions.positive.resultSeen)
    gaps.push(`positive outcome was ${positiveResult?.proofOutcome ?? "unknown"}`);
  const nonCanonical = controlStates.filter(
    (state) => state.resultSeen && state.canonicalObserved !== expectedControlStatuses[state.kind],
  );
  if (nonCanonical.length > 0)
    gaps.push(
      `controls not at canonical status: ${nonCanonical.map((state) => `${state.kind}=${state.canonicalObserved ?? "null"}`).join(", ")}`,
    );
  if (!assemblyAccepted && assembly?.reason) gaps.push(`assembly rejected: ${assembly.reason}`);
  return {
    proofOutcome: "infrastructure_inconclusive",
    reason: gaps.join("; ") || "incomplete factual coverage",
    controlStates,
  };
}

export function orchestrateConsumerConvergenceProbe(input) {
  const rawRoot = resolve(input.rawRoot);
  const outputDir = resolve(input.outputDir);
  mkdirSync(outputDir, { recursive: true });

  const manifest = buildProbeManifest({ rawRoot });
  // Immutable-input retention: measure factually BEFORE any exclusion, then
  // record the full registry in the manifest; the physical dedupe runs only
  // after the manifest write below.
  const immutableInputRetention = measureImmutableInputs(manifest, rawRoot);
  manifest.immutableInputRetention = immutableInputRetention;
  const manifestPath = join(outputDir, "consumer-convergence-orchestrator-manifest.json");
  const writeManifestDocument = (retention) =>
    atomicWriteJson(manifestPath, {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-orchestrator-manifest",
      // probe-side measurement identity — unique, stable within this
      // execution, never the raw CI ids (Backend adjudication)
      runId: manifest.runId,
      attemptId: manifest.attemptId,
      externalCorrelation: manifest.externalCorrelation,
      immutableInputRetention: {
        policy: retention.policy,
        candidates: retention.candidates.map((candidate) => ({
          relativePath: candidate.relativePath,
          sha256: candidate.sha256,
          sizeBytes: candidate.sizeBytes,
          provenance: candidate.provenance,
          instances: candidate.instances,
          retainedCopy: candidate.retainedCopy,
          copiesRemoved: candidate.copiesRemoved,
          excludedPaths: candidate.excludedPaths ?? [],
          copyError: candidate.copyError ?? null,
        })),
        excludedPathsByExecution: retention.excludedPathsByExecution ?? {},
        integrityViolations: retention.integrityViolations,
      },
      executions: Object.fromEntries(
        Object.entries(manifest.executions).map(([name, facts]) => [
          name,
          {
            resultSeen: facts.resultSeen,
            proofOutcome: facts.result?.proofOutcome ?? null,
            lifecycleTermination: facts.lifecycle?.termination ?? null,
            lifecycleResultSeen: facts.lifecycle?.resultSeen ?? null,
          },
        ]),
      ),
      honestInvariant:
        "this manifest records facts only; it never writes results in the product's name and never infers outcomes",
    });

  // Phase 1: every measurement is registered BEFORE any exclusion.
  writeManifestDocument(immutableInputRetention);
  // Physical deduplication — dynamic evidence is never touched by construction.
  executeImmutableInputDeduplication(immutableInputRetention);
  // Phase 2: the manifest is rewritten atomically with the FACTUAL exclusion
  // outcome per execution — never the planned list alone.
  writeManifestDocument(immutableInputRetention);

  // Assembly: fail-closed. Rejection is an honest outcome, never hidden.
  let assembly;
  try {
    assembly = assembleConsumerConvergenceEvidence(manifest);
  } catch (error) {
    assembly = {
      assembled: false,
      reason:
        error instanceof AssemblyRejection
          ? error.message
          : `unexpected assembly error: ${error instanceof Error ? error.message : String(error)}`,
      category: error instanceof AssemblyRejection ? error.category : "incomplete",
    };
  }

  let evidencePath = null;
  let rejectionPath = null;
  // Canonical evidence lives INSIDE the raw artifact root — same pattern as
  // the hidden-view probe (raw/rev003-hidden-view-evidence.json): every proof
  // artifact stays contained in the raw root the workflow uploads.
  if (assembly.assembled === true) {
    evidencePath = join(rawRoot, "consumer-convergence-evidence.json");
    atomicWriteJson(evidencePath, assembly.document);
  } else {
    rejectionPath = join(rawRoot, "assembly-rejection.json");
    atomicWriteJson(rejectionPath, {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-assembly-rejection",
      reason: assembly.reason,
      category: assembly.category ?? "incomplete",
      honestInvariant:
        "the canonical evidence document is never written when assembly validation fails; absence of evidence is not proof failure",
      rejectedAt: new Date().toISOString(),
    });
  }

  const classification = classifyProofOutcome({ manifest, assembly });

  const installEvidence = readJsonIfExists(join(rawRoot, "packaged-install-evidence.json"));

  const executionsSummary = Object.fromEntries(
    Object.entries(manifest.executions).map(([name, facts]) => [
      name,
      {
        resultSeen: facts.resultSeen,
        proofOutcome: facts.result?.proofOutcome ?? null,
        reviewId: facts.result?.reviewId ?? null,
        lifecycle: facts.lifecycle
          ? {
              termination: facts.lifecycle.termination,
              resultSeen: facts.lifecycle.resultSeen,
              earlyExitBeforeResult: facts.lifecycle.earlyExitBeforeResult,
            }
          : null,
        // Factual phase timing — makes the cause of a long execution
        // diagnosable in the next run (download/install/readiness/review
        // spans derived strictly from recorded timestamps; null when absent)
        phaseFacts: derivePhaseTimings({ ...facts, installEvidence }),
      },
    ]),
  );

  const result = {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-ci-probe-result",
    proofOutcome: classification.proofOutcome,
    // probe-side measurement identity — corroborated against the canonical
    // evidence document by the workflow enforcement (never raw CI ids)
    runId: manifest.runId,
    attemptId: manifest.attemptId,
    inconclusiveOrFailureReason:
      classification.proofOutcome === "proof_pass" ? undefined : classification.reason,
    externalCorrelation: manifest.externalCorrelation,
    rawArtifactRoot: rawRoot,
    evidenceDocumentPath: evidencePath,
    assemblyRejectionPath: rejectionPath,
    assemblyRejectionCategory: assembly.assembled === false ? assembly.category : null,
    hostIntegrityAmbiguityNeverProofFailed: true,
    platform: { os: "linux", arch: "x64" },
    packageInstallEvidencePath: join(rawRoot, "packaged-install-evidence.json"),
    executions: executionsSummary,
    // Honest invariants — structural, always true.
    infrastructureInconclusiveNeverCountsAsProof: true,
    infrastructureInconclusiveBreaksConsecutivePassCounting: true,
    orchestratorNeverWritesResultOnBehalfOfProduct: true,
    productiveRuntimeTimeoutUnchangedAt60Minutes: true,
    hostSideLifecycleNeverDependsOnProductSelfExit: true,
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      consumerConvergenceHomologated: false,
      agentWorkloadSandboxedInRuntime: false,
      temporalStability: false,
      // Strictly factual execution flags only.
      positiveCompositionExecuted: manifest.executions.positive.resultSeen,
      allExecutionsProducedProductResults:
        Object.values(manifest.executions).every((facts) => facts.resultSeen) === true,
    },
  };
  if (result.inconclusiveOrFailureReason === undefined) delete result.inconclusiveOrFailureReason;

  const resultPath = join(outputDir, "consumer-convergence-ci-probe-result.json");
  atomicWriteJson(resultPath, result);
  return { result, resultPath, evidencePath, rejectionPath, manifest };
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rawRoot = argValue(process.argv, "--raw-root");
  const outputDir = argValue(process.argv, "--output-dir");
  if (!rawRoot || !outputDir) {
    console.error("--raw-root and --output-dir are required");
    process.exit(64);
  }
  try {
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    console.log(`proofOutcome=${outcome.result.proofOutcome}`);
  } catch (error) {
    // Even an orchestrator-level failure must produce an honest result file.
    const fallback = {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      inconclusiveOrFailureReason: `orchestrator infrastructure failure: ${error instanceof Error ? error.message : String(error)}`,
      infrastructureInconclusiveNeverCountsAsProof: true,
      infrastructureInconclusiveBreaksConsecutivePassCounting: true,
      claims: {
        productWideReady: false,
        multiplatformSupport: false,
        rev003Homologated: false,
        consumerConvergenceHomologated: false,
        agentWorkloadSandboxedInRuntime: false,
        temporalStability: false,
      },
    };
    atomicWriteJson(
      join(resolve(outputDir), "consumer-convergence-ci-probe-result.json"),
      fallback,
    );
    console.error(fallback.inconclusiveOrFailureReason);
    process.exit(1);
  }
}
