import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { validateHiddenViewScenarioExecutionFact } from "./review-hidden-view-execution-facts";

function fixture() {
  const artifactRoot = mkdtempSync(join(tmpdir(), "hidden-facts-root-"));
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
  const fact = {
    scope: {
      runId: "review-run-1",
      originSessionId: "origin-session-1",
      originAgentRunId: "origin-agent-run-1",
      sourceSnapshotId: "source-snapshot-1",
      sessionScope: "child-session-1",
    },
    attemptId: "attempt-1",
    captureRoot,
    conversationId: "conversation-1",
    alternateConversationId: "conversation-2",
    initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    runtime: {
      installationId: "praxis-kiri-runtime",
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
      platform: "linux-x64",
      ownership: "managed" as const,
    },
  };
  const stores = {
    ledger: { getRun: vi.fn(() => ({ executionStatus: "running" })) },
    execution: { getAttempt: vi.fn(() => ({ state: "running" })) },
    conversationExists: vi.fn(() => true),
  };
  return { artifactRoot, captureRoot, fact, stores };
}

describe("validateHiddenViewScenarioExecutionFact", () => {
  it("accepts facts backed by live running stores and contained real roots", async () => {
    const { artifactRoot, fact, stores } = fixture();
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).resolves.toBeUndefined();
    expect(stores.ledger.getRun).toHaveBeenCalledWith(fact.scope);
    expect(stores.execution.getAttempt).toHaveBeenCalledWith(fact.scope, fact.attemptId);
  });

  it("fails closed when the run is not running in the live ledger", async () => {
    const { artifactRoot, fact, stores } = fixture();
    stores.ledger.getRun.mockReturnValue({ executionStatus: "queued" } as never);
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("allows an absent attempt because the productive execution chain creates it", async () => {
    const { artifactRoot, fact, stores } = fixture();
    stores.execution.getAttempt.mockImplementation(() => {
      throw new Error("Review attempt is unavailable in the requested scope");
    });
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).resolves.toBeUndefined();
  });

  it("does not treat arbitrary attempt-store failures as productive absence", async () => {
    const { artifactRoot, fact, stores } = fixture();
    stores.execution.getAttempt.mockImplementation(() => {
      throw new Error("database unavailable");
    });
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("fails closed when the attempt already exists settled", async () => {
    const { artifactRoot, fact, stores } = fixture();
    stores.execution.getAttempt.mockReturnValue({ state: "completed" } as never);
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("fails closed when a conversation or capture root is not factual", async () => {
    const { artifactRoot, fact, stores } = fixture();
    stores.conversationExists.mockReturnValue(false);
    await expect(
      validateHiddenViewScenarioExecutionFact(artifactRoot, fact, stores as never),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });

    stores.conversationExists.mockReturnValue(true);
    await expect(
      validateHiddenViewScenarioExecutionFact(
        artifactRoot,
        { ...fact, captureRoot: join(artifactRoot, "missing") },
        stores as never,
      ),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });
});
