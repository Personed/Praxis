import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev003HiddenViewContract } from "./validate-rev003-hidden-view-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev003-hidden-view-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev003-hidden-view-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev003HiddenViewContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-003 hidden-view structural fixtures are valid without claiming implementation or proof", () => {
  const result = validateRev003HiddenViewContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("production_infrastructure_partial_not_probe_ready");
  expect(contract.scope).toContain("partial production infrastructure only");
  expect(contract.scope).toContain("end-to-end ReviewRun integration");
  expect(contract.scope).toContain("REV-003 homologation");
});

test("capture is owned by the review execution and never by the visual component", () => {
  const owner = cloneContract();
  owner.fixtures.tabDeselectedCaptureContinues.ownership.ownerType = "browser_view";
  expectInvalid(owner, "capture must be owned by review_run_execution");

  const visual = cloneContract();
  visual.fixtures.tabDeselectedCaptureContinues.ownership.visualComponentOwnsCapture = true;
  expectInvalid(visual, "visualComponentOwnsCapture: must remain false");

  const consumer = cloneContract();
  consumer.fixtures.tabDeselectedCaptureContinues.ownership.viewIsConsumerOnly = false;
  expectInvalid(consumer, "viewIsConsumerOnly: must remain true");
});

test("hidden state and same-run conversation switch never stop capture", () => {
  const hidden = cloneContract();
  hidden.fixtures.tabDeselectedCaptureContinues.stopContract.hiddenStateAloneStopsCapture = true;
  expectInvalid(hidden, "hiddenStateAloneStopsCapture: must remain false");

  const conversation = cloneContract();
  conversation.fixtures.conversationSwitchSameRunCaptureContinues.stopContract.conversationSwitchWithinSameRunStopsCapture = true;
  expectInvalid(conversation, "conversationSwitchWithinSameRunStopsCapture: must remain false");

  const discontinued = cloneContract();
  discontinued.fixtures.windowMinimizedCaptureContinues.hiddenTransition.captureContinuesWhileHidden = false;
  expectInvalid(discontinued, "captureContinuesWhileHidden: must remain true");
});

test("required hidden-state coverage cannot be removed", () => {
  const missing = cloneContract();
  delete missing.fixtures.windowMinimizedCaptureContinues;
  expectInvalid(missing, "fixtures must cover required hidden state window_minimized");

  const noConversation = cloneContract();
  delete noConversation.fixtures.conversationSwitchSameRunCaptureContinues;
  expectInvalid(noConversation, "fixtures must cover conversation_switched");
});

test("transition events stay in the same execution and expose visible-hidden-visible ordering", () => {
  const run = cloneContract();
  run.fixtures.tabDeselectedCaptureContinues.hiddenTransition.transitionEvents[1].reviewRunId =
    "other-run";
  expectInvalid(run, "must match the owning review run");

  const noVisible = cloneContract();
  noVisible.fixtures.tabDeselectedCaptureContinues.hiddenTransition.transitionEvents[2].visibility =
    "hidden";
  expectInvalid(noVisible, "visible state after hidden is required");

  const order = cloneContract();
  order.fixtures.tabDeselectedCaptureContinues.hiddenTransition.transitionEvents[2].sequence = 2;
  expectInvalid(order, "sequence: must increase monotonically");
});

test("conversation switch evidence must observe different conversations", () => {
  const invalid = cloneContract();
  for (const event of invalid.fixtures.conversationSwitchSameRunCaptureContinues.hiddenTransition
    .transitionEvents)
    event.conversationId = "same-conversation";
  expectInvalid(invalid, "conversation switch must observe different conversations");
});

test("before during after checkpoints have increasing sequence offsets and frames", () => {
  const sequence = cloneContract();
  sequence.fixtures.tabDeselectedCaptureContinues.checkpoints.afterHidden.sequence = 2;
  expectInvalid(sequence, "sequence must increase before/during/after hidden");

  const offset = cloneContract();
  offset.fixtures.tabDeselectedCaptureContinues.checkpoints.duringHidden.videoOffsetMs = 4500;
  expectInvalid(offset, "videoOffsetMs must increase before/during/after hidden");

  const frame = cloneContract();
  frame.fixtures.windowMinimizedCaptureContinues.checkpoints.afterHidden.frameMarker = 20;
  expectInvalid(frame, "frameMarker must increase before/during/after hidden");

  const visibility = cloneContract();
  visibility.fixtures.windowMinimizedCaptureContinues.checkpoints.duringHidden.observedVisibility =
    "visible";
  expectInvalid(visibility, "observedVisibility: must be hidden");
});

test("video evidence must cover hidden interval and be finalized playable and measurable", () => {
  const interval = cloneContract();
  interval.fixtures.tabDeselectedCaptureContinues.evidencePackage.video.includesHiddenInterval = false;
  expectInvalid(interval, "includesHiddenInterval: must remain true");

  const finalized = cloneContract();
  finalized.fixtures.tabDeselectedCaptureContinues.evidencePackage.video.finalized = false;
  expectInvalid(finalized, "finalized: must remain true");

  const duration = cloneContract();
  duration.fixtures.tabDeselectedCaptureContinues.evidencePackage.ffprobeDurationSeconds = 3;
  expectInvalid(duration, "must cover the after-hidden checkpoint");

  const hash = cloneContract();
  hash.fixtures.tabDeselectedCaptureContinues.evidencePackage.video.sha256 = "bad";
  expectInvalid(hash, "sha256: must be sha256 hex");
});

test("forced container removal is fail-closed and cannot claim finalized hidden-view proof", () => {
  const removal = cloneContract();
  const control = removal.fixtures.mandatoryStopMatrix.negativeControls.find(
    (entry) => entry.trigger === "container_removed",
  );
  control.artifactFinalized = true;
  expectInvalid(removal, "forced container removal cannot claim finalization");

  const outcome = cloneContract();
  outcome.fixtures.mandatoryStopMatrix.negativeControls.find(
    (entry) => entry.trigger === "container_removed",
  ).proofOutcome = "negative_control_stopped_after_finalization";
  expectInvalid(outcome, "forced container removal must fail closed");
});

test("mandatory stop matrix covers every required trigger and is not caused by hiding", () => {
  const missing = cloneContract();
  missing.fixtures.mandatoryStopMatrix.negativeControls =
    missing.fixtures.mandatoryStopMatrix.negativeControls.filter(
      (control) => control.trigger !== "cancel_review_run",
    );
  expectInvalid(missing, "missing mandatory trigger cancel_review_run");

  const continued = cloneContract();
  continued.fixtures.mandatoryStopMatrix.negativeControls[0].captureStopped = false;
  expectInvalid(continued, "captureStopped: must remain true");

  const hiddenCause = cloneContract();
  hiddenCause.fixtures.mandatoryStopMatrix.negativeControls[0].stopWasCausedByHiddenState = true;
  expectInvalid(hiddenCause, "stopWasCausedByHiddenState: must remain false");
});

test("assessment preserves design decisions and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementava captura de produção");
  expect(assessment).toContain("ReviewRun/RuntimeManager é a dona");
  expect(assessment).toContain("aba deselecionada e janela minimizada");
  expect(assessment).toContain(
    "trocar de conversa não interrompe captura dentro da mesma ReviewRun",
  );
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero READY");
});
