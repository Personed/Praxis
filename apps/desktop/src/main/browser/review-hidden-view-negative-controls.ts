import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { infrastructureInconclusive } from "./review-hidden-control-error";

export const hiddenViewMandatoryNegativeTriggers = [
  "close_hosting_tab",
  "close_workspace",
  "cancel_review_run",
  "complete_review_run",
  "container_removed",
] as const;

export type HiddenViewNegativeControlFact = {
  reviewRunId: string;
  captureSessionId: string;
  trigger: (typeof hiddenViewMandatoryNegativeTriggers)[number];
  captureStopped: true;
  ownerStopped: true;
  artifactFinalized: boolean;
  mandatoryStop: true;
  stopWasCausedByHiddenState: false;
  proofOutcome: string;
  productiveEvidence: {
    measuredAtExecution: true;
    captureOwnerManifestPath: string;
    captureEventsPath: string;
  };
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function expectedOutcome(trigger: string): string {
  return trigger === "container_removed"
    ? "fail_closed_no_hidden_view_proof"
    : "negative_control_stopped_after_finalization";
}

function validControlShape(value: unknown): value is HiddenViewNegativeControlFact {
  if (!object(value) || !object(value.productiveEvidence)) return false;
  const trigger = value.trigger;
  if (
    !nonEmpty(value.reviewRunId) ||
    !nonEmpty(value.captureSessionId) ||
    typeof trigger !== "string" ||
    !hiddenViewMandatoryNegativeTriggers.includes(trigger as never) ||
    value.captureStopped !== true ||
    value.ownerStopped !== true ||
    typeof value.artifactFinalized !== "boolean" ||
    value.mandatoryStop !== true ||
    value.stopWasCausedByHiddenState !== false ||
    value.proofOutcome !== expectedOutcome(trigger) ||
    value.productiveEvidence.measuredAtExecution !== true ||
    !nonEmpty(value.productiveEvidence.captureOwnerManifestPath) ||
    !nonEmpty(value.productiveEvidence.captureEventsPath)
  ) {
    return false;
  }
  return value.artifactFinalized === (trigger !== "container_removed");
}

async function containedExistingFile(
  root: string,
  candidate: string,
  label: string,
): Promise<string> {
  if (!isAbsolute(candidate)) throw new Error(`${label} must be absolute`);
  const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
  const rel = relative(realRoot, realCandidate);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(`${label} escapes the factual capture root`);
  }
  return realCandidate;
}

function captureStopEvents(text: string): Array<Record<string, unknown>> {
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Verifies that the mandatory negative-control matrix is backed by durable
 * artifacts produced by the productive capture owner. A manifest entry alone
 * is never measurement: without owner manifest/events corroborating the exact
 * run, capture session, stop reason and finalization fact, composition fails
 * closed as infrastructure_inconclusive. */
export async function validateMeasuredHiddenViewNegativeControls(input: {
  captureRoot: string;
  negativeControls: unknown[];
  scenarioRunIds: ReadonlySet<string>;
  scenarioCaptureSessionIds?: ReadonlySet<string>;
}): Promise<HiddenViewNegativeControlFact[]> {
  try {
    if (!Array.isArray(input.negativeControls) || input.negativeControls.length === 0) {
      throw new Error("negative-control matrix is absent");
    }
    const controls = input.negativeControls.map((control, index) => {
      if (!validControlShape(control)) {
        throw new Error(`negativeControls[${index}] is not a complete measured control fact`);
      }
      return control;
    });
    const triggers = new Set(controls.map((control) => control.trigger));
    for (const trigger of hiddenViewMandatoryNegativeTriggers) {
      if (!triggers.has(trigger)) throw new Error(`negative-control trigger ${trigger} is missing`);
    }
    const runIds = new Set<string>();
    const captureSessionIds = new Set<string>();
    const captureRoot = resolve(input.captureRoot);
    for (const control of controls) {
      if (runIds.has(control.reviewRunId) || captureSessionIds.has(control.captureSessionId)) {
        throw new Error("negative-control run or capture identity is reused");
      }
      if (input.scenarioRunIds.has(control.reviewRunId)) {
        throw new Error("negative-control measurement reuses a scenario ReviewRun");
      }
      runIds.add(control.reviewRunId);
      captureSessionIds.add(control.captureSessionId);

      const ownerManifestPath = await containedExistingFile(
        captureRoot,
        resolve(control.productiveEvidence.captureOwnerManifestPath),
        "negative-control owner manifest",
      );
      const eventsPath = await containedExistingFile(
        captureRoot,
        resolve(control.productiveEvidence.captureEventsPath),
        "negative-control events",
      );
      const ownerManifest = JSON.parse(await readFile(ownerManifestPath, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        ownerManifest.reviewRunId !== control.reviewRunId ||
        ownerManifest.captureSessionId !== control.captureSessionId ||
        ownerManifest.ownerType !== "review_run_execution" ||
        ownerManifest.visualComponentOwnsCapture !== false ||
        ownerManifest.viewIsConsumerOnly !== true ||
        ownerManifest.ownerActive !== false ||
        ownerManifest.stopReason !== control.trigger ||
        ownerManifest.finalizedBeforeRemoval !== control.artifactFinalized
      ) {
        throw new Error(
          `negative-control ${control.trigger} owner manifest does not corroborate the measured stop fact`,
        );
      }
      const events = captureStopEvents(await readFile(eventsPath, "utf8"));
      const stopped = events.some(
        (event) =>
          event.type === "capture_stopped" &&
          event.reviewRunId === control.reviewRunId &&
          event.captureSessionId === control.captureSessionId &&
          event.detail === control.trigger,
      );
      if (!stopped) {
        throw new Error(
          `negative-control ${control.trigger} events do not corroborate capture termination`,
        );
      }
    }
    return controls;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `negative-control matrix is not factually measured: ${detail}`,
    );
  }
}
