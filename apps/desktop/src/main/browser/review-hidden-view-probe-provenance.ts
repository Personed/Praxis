import type { BrowserBounds } from "../../shared/contracts";
import {
  validateCanonicalContextSnapshot,
  validateCanonicalSourceSnapshot,
} from "../agent/review-canonical-snapshots";
import type { ReviewExecutionScope, ReviewExecutionStore } from "../agent/review-execution-store";
import { type ReviewLedgerStore, requireReviewLedgerIdentity } from "../agent/review-ledger-store";
import {
  infrastructureInconclusive,
  ReviewHiddenControlError,
} from "./review-hidden-control-error";
import {
  type HiddenViewRuntimeInputFact,
  type productionHiddenViewFactStores,
  validateHiddenViewScenarioExecutionFact,
} from "./review-hidden-view-execution-facts";

export const rev003HiddenViewProbeProvenanceKind = "rev003-hidden-view-probe-provenance";
export const rev003HiddenViewProbeOriginLabel = "rev003-hidden-view-probe-no-user-workload";

export type HiddenViewProbeScenarioProvenance = {
  hiddenState: string;
  scope: ReviewExecutionScope;
  attemptId: string;
  provenance: {
    originMessageId: string;
    workspaceId: string;
    mode: string;
    modelSelection: { providerId: string; modelId: string; effortId: string };
    environmentProfileId: string;
    policySnapshotId: string;
  };
};

export type HiddenViewProbeProvenanceManifest = {
  schemaVersion: 1;
  kind: typeof rev003HiddenViewProbeProvenanceKind;
  probeOriginLabel: typeof rev003HiddenViewProbeOriginLabel;
  primaryConversationId: string;
  alternateConversationId: string;
  captureRoot: string;
  initialBounds: BrowserBounds;
  runtime: HiddenViewRuntimeInputFact;
  negativeControls: unknown[];
  scenarios: HiddenViewProbeScenarioProvenance[];
};

type Stores = Parameters<typeof productionHiddenViewFactStores>[0] extends never
  ? never
  : {
      ledger: Pick<ReviewLedgerStore, "getRun">;
      execution: Pick<ReviewExecutionStore, "getAttempt">;
      conversationExists(sessionId: string): boolean;
    };

const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
] as const;

function identity(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    requireReviewLedgerIdentity(value);
    return true;
  } catch {
    return false;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bounds(value: unknown): value is BrowserBounds {
  if (!object(value)) return false;
  return (
    [value.x, value.y, value.width, value.height].every(
      (entry) => Number.isInteger(entry) && Number.isFinite(entry),
    ) &&
    (value.width as number) > 0 &&
    (value.height as number) > 0
  );
}

function runtime(value: unknown): value is HiddenViewRuntimeInputFact {
  return (
    object(value) &&
    identity(value.installationId) &&
    identity(value.compatibleProfileKey) &&
    identity(value.platform) &&
    ["managed", "external_compatible", "external_incompatible"].includes(value.ownership as string)
  );
}

function scope(value: unknown): value is ReviewExecutionScope {
  return (
    object(value) &&
    [
      value.runId,
      value.originSessionId,
      value.originAgentRunId,
      value.sourceSnapshotId,
      value.sessionScope,
    ].every(identity)
  );
}

function scenario(value: unknown): value is HiddenViewProbeScenarioProvenance {
  if (!object(value) || !states.includes(value.hiddenState as never) || !scope(value.scope))
    return false;
  if (!identity(value.attemptId) || !object(value.provenance)) return false;
  const provenance = value.provenance;
  const model = provenance.modelSelection;
  return (
    identity(provenance.originMessageId) &&
    identity(provenance.workspaceId) &&
    identity(provenance.mode) &&
    object(model) &&
    identity(model.providerId) &&
    identity(model.modelId) &&
    identity(model.effortId) &&
    identity(provenance.environmentProfileId) &&
    identity(provenance.policySnapshotId)
  );
}

export function readHiddenViewProbeProvenanceManifest(
  value: unknown,
): HiddenViewProbeProvenanceManifest {
  if (!object(value)) throw infrastructureInconclusive("provenance manifest is not an object");
  if (value.schemaVersion !== 1 || value.kind !== rev003HiddenViewProbeProvenanceKind) {
    throw infrastructureInconclusive("unsupported provenance manifest schema or kind");
  }
  if (value.probeOriginLabel !== rev003HiddenViewProbeOriginLabel) {
    throw infrastructureInconclusive("probe origin is not explicitly labeled as non-user workload");
  }
  if (!identity(value.primaryConversationId) || !identity(value.alternateConversationId)) {
    throw infrastructureInconclusive("provenance manifest conversations are invalid");
  }
  if (typeof value.captureRoot !== "string" || value.captureRoot.length === 0) {
    throw infrastructureInconclusive("provenance manifest captureRoot is invalid");
  }
  if (!bounds(value.initialBounds) || !runtime(value.runtime)) {
    throw infrastructureInconclusive("provenance manifest bounds or runtime input are invalid");
  }
  if ("stopContract" in value) {
    throw infrastructureInconclusive(
      "stopContract is forbidden in the pre-execution provenance manifest; lifecycle facts are measured negative-control output",
    );
  }
  if (!Array.isArray(value.negativeControls) || value.negativeControls.length === 0) {
    throw infrastructureInconclusive(
      "measured negative-control matrix is absent from provenance manifest",
    );
  }
  if (!Array.isArray(value.scenarios) || !value.scenarios.every(scenario)) {
    throw infrastructureInconclusive("provenance manifest scenarios are invalid");
  }
  const manifestStates = value.scenarios.map((entry) => entry.hiddenState);
  if (
    manifestStates.length !== states.length ||
    new Set(manifestStates).size !== states.length ||
    !states.every((state) => manifestStates.includes(state))
  ) {
    throw infrastructureInconclusive(
      "provenance manifest does not cover exactly the six required states",
    );
  }
  return value as HiddenViewProbeProvenanceManifest;
}

function sameRunProvenance(
  scenario: HiddenViewProbeScenarioProvenance,
  run: ReturnType<ReviewLedgerStore["getRun"]>,
): boolean {
  const expected = scenario.provenance;
  return (
    run.runId === scenario.scope.runId &&
    run.originSessionId === scenario.scope.originSessionId &&
    run.originAgentRunId === scenario.scope.originAgentRunId &&
    run.originMessageId === expected.originMessageId &&
    run.workspaceId === expected.workspaceId &&
    run.mode === expected.mode &&
    run.environmentProfileId === expected.environmentProfileId &&
    run.policySnapshotId === expected.policySnapshotId &&
    run.modelSelection.providerId === expected.modelSelection.providerId &&
    run.modelSelection.modelId === expected.modelSelection.modelId &&
    run.modelSelection.effortId === expected.modelSelection.effortId &&
    run.modelSelection.source === "origin-session-probe-controlled" &&
    run.modelSelection.fallback === "forbidden" &&
    run.sourceSnapshotId === scenario.scope.sourceSnapshotId &&
    run.childSessionId === scenario.scope.sessionScope
  );
}

/** Validates a probe provenance manifest against live product stores. The
 * manifest file only supplies candidate facts; execution is authorized solely
 * when those facts exactly match the persisted ReviewRun scope, running
 * attempt, product conversations and real contained capture root. */
export async function validateHiddenViewProbeProvenanceManifest(input: {
  artifactRoot: string;
  manifest: HiddenViewProbeProvenanceManifest;
  stores: Stores;
}): Promise<void> {
  try {
    const runIds = new Set<string>();
    const attemptIds = new Set<string>();
    for (const scenario of input.manifest.scenarios) {
      if (runIds.has(scenario.scope.runId) || attemptIds.has(scenario.attemptId)) {
        throw new Error("scenario execution facts are reused across the matrix");
      }
      runIds.add(scenario.scope.runId);
      attemptIds.add(scenario.attemptId);
      const run = input.stores.ledger.getRun(scenario.scope);
      if (!sameRunProvenance(scenario, run)) {
        throw new Error("manifest provenance does not match the persisted ReviewRun scope");
      }
      if (!run.contextSnapshotId) {
        throw new Error("persisted ReviewRun lacks a context snapshot fact");
      }
      await validateCanonicalSourceSnapshot(scenario.scope.sourceSnapshotId, input.artifactRoot);
      const contextArtifact = await validateCanonicalContextSnapshot(
        run.contextSnapshotId,
        input.artifactRoot,
      );
      if (
        contextArtifact.snapshot.runId !== run.runId ||
        contextArtifact.snapshot.originSessionId !== run.originSessionId ||
        contextArtifact.snapshot.originAgentRunId !== run.originAgentRunId
      ) {
        throw new Error(
          "canonical context snapshot does not belong to the persisted ReviewRun scope",
        );
      }
      await validateHiddenViewScenarioExecutionFact(
        input.artifactRoot,
        {
          scope: scenario.scope,
          attemptId: scenario.attemptId,
          captureRoot: input.manifest.captureRoot,
          conversationId: input.manifest.primaryConversationId,
          alternateConversationId: input.manifest.alternateConversationId,
          initialBounds: input.manifest.initialBounds,
          runtime: input.manifest.runtime,
        },
        input.stores,
      );
    }
  } catch (error) {
    if (error instanceof ReviewHiddenControlError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(`provenance manifest failed live-store validation: ${detail}`);
  }
}
