#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { isDirectCliEntrypoint } from "./direct-cli-entrypoint.mjs";
import {
  rev003HiddenViewProofOutcomes,
  rev003HiddenViewTransitionControls,
} from "./rev003-hidden-view-transition-controls.mjs";
import {
  measureFfprobeDuration,
  readVideoFrameMarker,
} from "./validate-rev003-hidden-view-evidence.mjs";

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readJsonLines(path) {
  const text = readFileSync(path, "utf8").trim();
  return text.length === 0 ? [] : text.split("\n").map((line) => JSON.parse(line));
}

function requirePositiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0)
    throw new Error(`${label} must be a positive integer`);
}

function shellQuoteConcatPath(path) {
  return path.replaceAll("'", "'\\''");
}

function copyArtifact(source, outputDir, name) {
  const target = join(outputDir, name);
  if (resolve(source) !== target) copyFileSync(source, target);
  return target;
}

function artifactEntry(root, path, artifactRef) {
  return {
    artifactRef,
    path: relative(root, path).split("\\").join("/"),
    sha256: sha256File(path),
    sizeBytes: statSync(path).size,
    measuredAtExecution: true,
  };
}

function parseFrameIndex(captureDir) {
  const frames = readJsonLines(join(captureDir, "frames", "index.jsonl"));
  if (frames.length < 2) throw new Error("capture frame index must contain at least two frames");
  let previousSequence = 0;
  let previousOffset = -1;
  for (const [index, frame] of frames.entries()) {
    requirePositiveInteger(frame.sequence, `frames[${index}].sequence`);
    if (frame.sequence <= previousSequence)
      throw new Error("capture frame sequence must increase monotonically");
    if (!Number.isFinite(frame.videoOffsetMs) || frame.videoOffsetMs < previousOffset)
      throw new Error("capture frame video offsets must be monotonic");
    if (typeof frame.frame !== "string" || !existsSync(join(captureDir, "frames", frame.frame)))
      throw new Error(`capture frame file missing for sequence ${frame.sequence}`);
    previousSequence = frame.sequence;
    previousOffset = frame.videoOffsetMs;
  }
  return frames;
}

function encodeFramesToVideo({ captureDir, frames, outputPath, coverOffsetMs }) {
  const concatPath = join(outputPath, "..", "frames.concat.txt");
  const lines = ["ffconcat version 1.0"];
  for (const [index, frame] of frames.entries()) {
    const next = frames[index + 1];
    const framePath = join(captureDir, "frames", frame.frame);
    lines.push(`file '${shellQuoteConcatPath(framePath)}'`);
    const durationMs = next
      ? Math.max(1, next.videoOffsetMs - frame.videoOffsetMs)
      : Math.max(250, coverOffsetMs + 250 - frame.videoOffsetMs);
    lines.push(`duration ${(durationMs / 1000).toFixed(3)}`);
  }
  const last = frames.at(-1);
  lines.push(`file '${shellQuoteConcatPath(join(captureDir, "frames", last.frame))}'`);
  writeFileSync(concatPath, `${lines.join("\n")}\n`);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatPath,
      "-vf",
      "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    { timeout: 120_000 },
  );
  return measureFfprobeDuration(outputPath);
}

function transitionEvents(events) {
  return events.filter((event) => !["frame_captured", "capture_failed"].includes(event.type));
}

function captureContinuesWhileHidden(events, frames) {
  const firstHidden = events.find((event) => event.visibility === "hidden");
  const visibleAfter = events.find(
    (event) => event.sequence > (firstHidden?.sequence ?? 0) && event.visibility === "visible",
  );
  if (!firstHidden || !visibleAfter) return false;
  return frames.some(
    (frame) =>
      frame.videoOffsetMs > firstHidden.videoOffsetMs &&
      frame.videoOffsetMs < visibleAfter.videoOffsetMs,
  );
}

function frameAtOrBefore(frames, videoOffsetMs) {
  return [...frames].reverse().find((frame) => frame.videoOffsetMs <= videoOffsetMs) ?? frames[0];
}

function validateProductionCaptureManifest(captureDir, input, ownerManifest) {
  const productionManifestPath = join(captureDir, "packaged", "production-manifest.json");
  if (!existsSync(productionManifestPath))
    throw new Error("productive hidden-view raw export manifest is missing");
  const productionManifest = readJson(productionManifestPath);
  if (productionManifest?.kind !== "hidden-view-raw-capture-export")
    throw new Error("productive hidden-view raw export manifest has the wrong kind");
  if (productionManifest.runId !== input.runId)
    throw new Error("scenario runId does not match the productive raw export");
  if (productionManifest.attemptId !== input.attemptId)
    throw new Error("scenario attemptId does not match the productive raw export");
  if (productionManifest.hiddenState !== input.hiddenState)
    throw new Error("scenario hiddenState does not match the productive raw export");
  if (productionManifest.runId !== ownerManifest.reviewRunId)
    throw new Error("scenario runId does not match the capture owner reviewRunId");
  if (productionManifest.ownerManifest?.reviewRunId !== ownerManifest.reviewRunId)
    throw new Error("productive raw export owner reviewRunId does not match capture owner");
  if (productionManifest.ownerManifest?.captureSessionId !== ownerManifest.captureSessionId)
    throw new Error("productive raw export captureSessionId does not match capture owner");
  if (productionManifest.productionEncodesVideo !== false)
    throw new Error("production must not encode hidden-view proof video");
  if (productionManifest.probeSideOwnsEncoding !== true)
    throw new Error("probe-side encoding ownership must remain explicit");
  return productionManifest;
}

export function hiddenViewProofOutcomeError(outcome, message, cause) {
  const error = new Error(`[${outcome}] ${message}`);
  error.name = "HiddenViewProofOutcomeError";
  error.proofOutcome = outcome;
  if (cause) error.cause = cause;
  return error;
}

function hiddenTransitionMatches(event, hiddenState) {
  return event?.visibility === "hidden" && (event?.hiddenState ?? event?.type) === hiddenState;
}

function factualConfirmationErrors(event, hiddenState, ownerManifest) {
  const errors = [];
  const confirmation = event?.factualConfirmation;
  const label = `${hiddenState}.factualConfirmation`;
  if (!confirmation || typeof confirmation !== "object" || Array.isArray(confirmation))
    return [`${label} is required for the factual hidden transition`];
  if (confirmation.mechanism !== rev003HiddenViewTransitionControls[hiddenState])
    errors.push(`${label}.mechanism must be ${rev003HiddenViewTransitionControls[hiddenState]}`);
  if (
    !confirmation.evidence ||
    typeof confirmation.evidence !== "object" ||
    Array.isArray(confirmation.evidence)
  )
    errors.push(`${label}.evidence is required`);
  else {
    if (
      typeof confirmation.evidence.observable !== "string" ||
      confirmation.evidence.observable.length === 0
    )
      errors.push(`${label}.evidence.observable must be a non-empty independent observable`);
    if (
      typeof confirmation.evidence.observation !== "string" ||
      confirmation.evidence.observation.length === 0
    )
      errors.push(`${label}.evidence.observation must contain the measured confirmation fact`);
  }
  if (confirmation.independentObservable !== true)
    errors.push(`${label}.independentObservable must remain true`);
  if (confirmation.confirmed !== true) errors.push(`${label}.confirmed must remain true`);
  if (
    confirmation.reviewRunId !== event.reviewRunId ||
    confirmation.reviewRunId !== ownerManifest.reviewRunId
  )
    errors.push(`${label}.reviewRunId must correlate to the same review run`);
  if (
    confirmation.captureSessionId !== ownerManifest.captureSessionId ||
    event.captureSessionId !== ownerManifest.captureSessionId
  )
    errors.push(`${label}.captureSessionId must correlate to the same capture session`);
  return errors;
}

export function validateMeasuredLifecycleStopContract(stopContract) {
  if (!stopContract || typeof stopContract !== "object" || Array.isArray(stopContract))
    throw new Error(
      "measured lifecycle stopContract is required; the adapter does not fabricate stop facts",
    );
  for (const key of [
    "closeHostingTabStopsCapture",
    "closeWorkspaceStopsCapture",
    "cancelOrCompleteRunStopsCapture",
    "containerRemovalStopsCapture",
  ])
    if (stopContract[key] !== true)
      throw new Error(`${key} must be measured true by the negative-control matrix`);
  for (const key of [
    "hiddenStateAloneStopsCapture",
    "conversationSwitchWithinSameRunStopsCapture",
    "measurementProvenance",
  ])
    if (key in stopContract)
      throw new Error(
        `${key} is an execution output invariant and is forbidden as pre-execution stopContract input`,
      );
}

function executionMeasuredStopContract(input) {
  return {
    ...input.stopContract,
    hiddenStateAloneStopsCapture: false,
  };
}

function validatePackagingInput(input) {
  for (const field of ["captureDir", "outputDir", "hiddenState", "runId", "attemptId", "tracePath"])
    if (typeof input[field] !== "string" || input[field].length === 0)
      throw new Error(`${field} is required`);
  validateMeasuredLifecycleStopContract(input.stopContract);
}

export function packageHiddenViewScenario(input) {
  let transitionConfirmed = false;
  try {
    validatePackagingInput(input);
    const captureDir = resolve(input.captureDir);
    const ownerManifest = readJson(join(captureDir, "manifest.json"));
    validateProductionCaptureManifest(captureDir, input, ownerManifest);
    const events = readJsonLines(join(captureDir, "events.jsonl"));
    const hiddenEvents = events.filter((event) =>
      hiddenTransitionMatches(event, input.hiddenState),
    );
    if (hiddenEvents.length !== 1)
      throw hiddenViewProofOutcomeError(
        rev003HiddenViewProofOutcomes.infrastructureInconclusive,
        `${input.hiddenState}: exactly one matching factual hidden transition is required; observed ${hiddenEvents.length}`,
      );
    const confirmationErrors = factualConfirmationErrors(
      hiddenEvents[0],
      input.hiddenState,
      ownerManifest,
    );
    if (confirmationErrors.length > 0)
      throw hiddenViewProofOutcomeError(
        rev003HiddenViewProofOutcomes.infrastructureInconclusive,
        `${input.hiddenState}: hidden transition lacks factual confirmation: ${confirmationErrors.join("; ")}`,
      );
    transitionConfirmed = true;
    return packageHiddenViewScenarioConfirmed(input);
  } catch (error) {
    if (error?.proofOutcome) throw error;
    const outcome = transitionConfirmed
      ? rev003HiddenViewProofOutcomes.proofFailed
      : rev003HiddenViewProofOutcomes.infrastructureInconclusive;
    throw hiddenViewProofOutcomeError(
      outcome,
      `${input?.hiddenState ?? "unknown_hidden_state"}: packaging failed fail-closed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

function packageHiddenViewScenarioConfirmed(input) {
  validatePackagingInput(input);
  const captureDir = resolve(input.captureDir);
  const outputDir = resolve(input.outputDir);
  mkdirSync(outputDir, { recursive: true });
  const ownerManifest = readJson(join(captureDir, "manifest.json"));
  if (ownerManifest.finalizedBeforeRemoval !== true)
    throw new Error("capture owner did not finalize artifacts before removal");
  if (ownerManifest.stopReason === "container_removed")
    throw new Error("forced container removal cannot be packaged as hidden-view proof");
  const events = readJsonLines(join(captureDir, "events.jsonl"));
  const frames = parseFrameIndex(captureDir);
  const transitions = transitionEvents(events);
  if (transitions.length < 3) throw new Error("capture has insufficient transition events");
  const factualHiddenTransition = transitions.some((event) =>
    hiddenTransitionMatches(event, input.hiddenState),
  );
  if (!factualHiddenTransition)
    throw new Error(`capture does not contain a factual ${input.hiddenState} hidden transition`);
  const checkpoints = ownerManifest.checkpoints;
  for (const key of ["beforeHidden", "duringHidden", "afterHidden"]) {
    if (!checkpoints?.[key]) throw new Error(`capture checkpoint ${key} missing`);
  }
  const continuation = captureContinuesWhileHidden(events, frames);
  if (!continuation) throw new Error("capture continuity while hidden was not measured");
  const videoPath = join(outputDir, "video.mp4");
  const duration = encodeFramesToVideo({
    captureDir,
    frames,
    outputPath: videoPath,
    coverOffsetMs: checkpoints.afterHidden.videoOffsetMs,
  });
  for (const [checkpointName, checkpoint] of Object.entries(checkpoints)) {
    const observedMarker = readVideoFrameMarker(videoPath, checkpoint.videoOffsetMs);
    if (observedMarker !== checkpoint.frameMarker)
      throw new Error(
        `${checkpointName} marker mismatch: metadata ${checkpoint.frameMarker}, encoded video ${observedMarker}`,
      );
  }
  const finalFrame = frameAtOrBefore(frames, checkpoints.afterHidden.videoOffsetMs);
  const screenshotPath = copyArtifact(
    join(captureDir, "frames", finalFrame.frame),
    outputDir,
    "screenshot.png",
  );
  const eventLogPath = copyArtifact(join(captureDir, "events.jsonl"), outputDir, "events.jsonl");
  const tracePath = copyArtifact(resolve(input.tracePath), outputDir, "trace.jsonl");
  const executionManifestPath = join(outputDir, "execution-manifest.json");
  writeFileSync(
    executionManifestPath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        runId: input.runId,
        attemptId: input.attemptId,
        hiddenState: input.hiddenState,
        ownerManifest,
        generatedBy: "package-rev003-hidden-view-evidence.mjs",
      },
      null,
      2,
    )}\n`,
  );
  const artifactRefPrefix = `artifact-${input.hiddenState.replaceAll("_", "-")}`;
  const evidencePackage = {
    schemaVersion: 1,
    video: {
      ...artifactEntry(outputDir, videoPath, `${artifactRefPrefix}-video`),
      finalized: true,
      includesHiddenInterval: continuation,
      playableVerified: true,
      visualMarkerEncoding: "hidden-view-rgba-v1",
    },
    trace: {
      ...artifactEntry(outputDir, tracePath, `${artifactRefPrefix}-trace`),
      sameExecution: true,
    },
    screenshot: {
      ...artifactEntry(outputDir, screenshotPath, `${artifactRefPrefix}-screenshot`),
      finalCheckpoint: true,
    },
    eventLog: {
      ...artifactEntry(outputDir, eventLogPath, `${artifactRefPrefix}-event-log`),
      captureTransitionEvents: true,
    },
    manifest: {
      ...artifactEntry(outputDir, executionManifestPath, `${artifactRefPrefix}-manifest`),
      runId: input.runId,
      attemptId: input.attemptId,
    },
    finalizedBeforeRemoval: true,
    sha256Verified: true,
    ffprobeDurationSeconds: duration,
  };
  const sameReviewRun = events.every((event) => event.reviewRunId === ownerManifest.reviewRunId);
  return {
    fixtureKind: "positive_hidden_continuity",
    ownership: {
      schemaVersion: 1,
      reviewRunId: ownerManifest.reviewRunId,
      captureSessionId: ownerManifest.captureSessionId,
      ownerType: ownerManifest.ownerType,
      visualComponentOwnsCapture: ownerManifest.visualComponentOwnsCapture,
      viewIsConsumerOnly: ownerManifest.viewIsConsumerOnly,
      ownerActive: continuation,
    },
    hiddenTransition: {
      schemaVersion: 1,
      hiddenState: input.hiddenState,
      sameReviewRun,
      conversationSwitchOnly: input.hiddenState === "conversation_switched",
      captureContinuesWhileHidden: continuation,
      proofOutcome: rev003HiddenViewProofOutcomes.proofPass,
      transitionEvents: transitions,
    },
    checkpoints,
    evidencePackage,
    stopContract: executionMeasuredStopContract(input),
  };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2)
    args[argv[index].replace(/^--/, "")] = argv[index + 1];
  return args;
}

if (isDirectCliEntrypoint(import.meta.url, "package-rev003-hidden-view-evidence.mjs")) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const stopContract = args["stop-contract"]
      ? readJson(resolve(args["stop-contract"]))
      : undefined;
    const scenario = packageHiddenViewScenario({
      captureDir: args["capture-dir"],
      outputDir: args["output-dir"],
      hiddenState: args["hidden-state"],
      runId: args["run-id"],
      attemptId: args["attempt-id"],
      tracePath: args.trace,
      stopContract,
    });
    const output = args.output
      ? resolve(args.output)
      : join(resolve(args["output-dir"]), "scenario.json");
    writeFileSync(output, `${JSON.stringify(scenario, null, 2)}\n`);
    console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
