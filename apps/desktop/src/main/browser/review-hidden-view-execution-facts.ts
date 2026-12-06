import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { BrowserBounds } from "../../shared/contracts";
import { getAgentSession } from "../agent/agent-store";
import type { ReviewExecutionScope, ReviewExecutionStore } from "../agent/review-execution-store";
import { type ReviewLedgerStore, requireReviewLedgerIdentity } from "../agent/review-ledger-store";
import {
  infrastructureInconclusive,
  ReviewHiddenControlError,
} from "./review-hidden-control-error";

export type HiddenViewRuntimeInputFact = {
  installationId: string;
  compatibleProfileKey: string;
  platform: string;
  ownership: "managed" | "external_compatible" | "external_incompatible";
};

export type HiddenViewScenarioExecutionFact = {
  scope: ReviewExecutionScope;
  attemptId: string;
  captureRoot: string;
  conversationId: string;
  alternateConversationId?: string;
  initialBounds: BrowserBounds;
  runtime: HiddenViewRuntimeInputFact;
};

type FactStores = {
  ledger: Pick<ReviewLedgerStore, "getRun">;
  execution: Pick<ReviewExecutionStore, "getAttempt">;
  conversationExists(sessionId: string): boolean;
};

function productionConversationExists(sessionId: string): boolean {
  return getAgentSession(sessionId) !== undefined;
}

function validIdentity(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    requireReviewLedgerIdentity(value);
    return true;
  } catch {
    return false;
  }
}

function validBounds(value: BrowserBounds): boolean {
  return (
    [value.x, value.y, value.width, value.height].every(
      (entry) => Number.isFinite(entry) && Number.isInteger(entry),
    ) &&
    value.width > 0 &&
    value.height > 0
  );
}

function validRuntime(value: HiddenViewRuntimeInputFact): boolean {
  return (
    validIdentity(value.installationId) &&
    validIdentity(value.compatibleProfileKey) &&
    validIdentity(value.platform) &&
    ["managed", "external_compatible", "external_incompatible"].includes(value.ownership)
  );
}

async function containedExistingPath(
  root: string,
  candidate: string,
  label: string,
): Promise<void> {
  if (!isAbsolute(root) || !isAbsolute(candidate)) {
    throw new Error(`${label} must be absolute`);
  }
  const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
  const rel = relative(realRoot, realCandidate);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(`${label} must be contained in the probe artifact root`);
  }
}

function validScope(scope: ReviewExecutionScope): boolean {
  return [
    scope.runId,
    scope.originSessionId,
    scope.originAgentRunId,
    scope.sourceSnapshotId,
    scope.sessionScope,
  ].every(validIdentity);
}

/** Validates execution facts against live product stores and real contained
 * paths. A provenance manifest or caller input is never sufficient by itself:
 * stale, missing, synthetic or mismatched facts fail closed as
 * infrastructure_inconclusive before any browser mutation. */
export async function validateHiddenViewScenarioExecutionFact(
  artifactRoot: string,
  fact: HiddenViewScenarioExecutionFact,
  stores: FactStores,
): Promise<void> {
  try {
    if (!validScope(fact.scope)) throw new Error("ReviewRun scope identity is invalid");
    if (!validIdentity(fact.attemptId)) throw new Error("execution attempt identity is invalid");
    if (!validRuntime(fact.runtime)) throw new Error("RuntimeManager input fact is invalid");
    if (!validBounds(fact.initialBounds)) {
      throw new Error("initial browser bounds are not measured positive integer bounds");
    }
    const run = stores.ledger.getRun(fact.scope);
    if (run.executionStatus !== "running") {
      throw new Error(`ReviewRun is ${run.executionStatus}, not running`);
    }
    try {
      const attempt = stores.execution.getAttempt(fact.scope, fact.attemptId);
      if (attempt.state !== "running") {
        throw new Error(`ReviewRun attempt is ${attempt.state}, not running`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("not running")) throw error;
      if (
        !(error instanceof Error) ||
        error.message !== "Review attempt is unavailable in the requested scope"
      ) {
        throw error;
      }
      // Absence is valid here: coordinator.begin creates the attempt through
      // the productive execution store immediately before capture.
    }
    if (!stores.conversationExists(fact.conversationId)) {
      throw new Error("primary conversation does not exist in the live product store");
    }
    if (
      fact.alternateConversationId !== undefined &&
      !stores.conversationExists(fact.alternateConversationId)
    ) {
      throw new Error("alternate conversation does not exist in the live product store");
    }
    await containedExistingPath(resolve(artifactRoot), resolve(fact.captureRoot), "capture root");
  } catch (error) {
    if (error instanceof ReviewHiddenControlError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `hidden-view execution fact is not live or verifiable: ${detail}`,
    );
  }
}

export function productionHiddenViewFactStores(
  ledger: Pick<ReviewLedgerStore, "getRun">,
  execution: Pick<ReviewExecutionStore, "getAttempt">,
): FactStores {
  return { ledger, execution, conversationExists: productionConversationExists };
}
