import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
} from "../agent/review-canonical-snapshots";
import { materializeReviewSource } from "../agent/review-source-snapshot";

import {
  readHiddenViewProbeProvenanceManifest,
  rev003HiddenViewProbeOriginLabel,
  rev003HiddenViewProbeProvenanceKind,
  validateHiddenViewProbeProvenanceManifest,
} from "./review-hidden-view-probe-provenance";

const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
];

async function fixture() {
  const artifactRoot = mkdtempSync(join(tmpdir(), "probe-provenance-"));
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
  const workspace = join(artifactRoot, "workspace");
  const staging = join(artifactRoot, "staging");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(workspace, "fixture.txt"), "canonical provenance fixture\n");
  const source = await canonicalizeReviewSourceSnapshot(
    await materializeReviewSource(workspace, staging),
    artifactRoot,
  );
  const contextSnapshotIds = new Map<string, string>();
  for (const [index] of states.entries()) {
    const scope = {
      runId: `review-run-${index}`,
      originSessionId: "origin-session",
      originAgentRunId: "origin-run",
    };
    const snapshot = {
      ...scope,
      originKind: "agent_tool_invocation" as const,
      originMessageId: "origin-message",
      originRequestEventCursor: null,
      eventCursor: 0,
      entryCount: 0,
    };
    const persisted = await persistCanonicalContextSnapshot(
      { readPage: () => ({ snapshot, entries: [], nextCursor: null }) },
      scope,
      artifactRoot,
    );
    contextSnapshotIds.set(scope.runId, persisted.contextSnapshotId);
  }
  const manifest = {
    schemaVersion: 1,
    kind: rev003HiddenViewProbeProvenanceKind,
    probeOriginLabel: rev003HiddenViewProbeOriginLabel,
    primaryConversationId: "conversation-1",
    alternateConversationId: "conversation-2",
    captureRoot,
    initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    runtime: {
      installationId: "installation",
      compatibleProfileKey: "profile",
      platform: "linux-x64",
      ownership: "managed",
    },
    negativeControls: [{ captureSessionId: "negative-capture" }],
    scenarios: states.map((hiddenState, index) => ({
      hiddenState,
      scope: {
        runId: `review-run-${index}`,
        originSessionId: "origin-session",
        originAgentRunId: "origin-run",
        sourceSnapshotId: source.sourceSnapshotId,
        sessionScope: `child-session-${index}`,
      },
      attemptId: `attempt-${index}`,
      provenance: {
        originMessageId: "origin-message",
        workspaceId: "workspace",
        mode: "review",
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
    })),
  };
  const stores = {
    ledger: {
      getRun: vi.fn((scope) => ({
        ...scope,
        originMessageId: "origin-message",
        workspaceId: "workspace",
        mode: "review",
        providerId: "unused",
        modelId: "unused",
        effortId: "unused",
        environmentProfileId: "environment",
        policySnapshotId: "policy",
        modelSelection: {
          providerId: "provider",
          modelId: "model",
          effortId: "effort",
          source: "origin-session-probe-controlled",
          fallback: "forbidden",
        },
        sourceSnapshotId: scope.sourceSnapshotId,
        contextSnapshotId: contextSnapshotIds.get(scope.runId),
        childSessionId: scope.sessionScope,
        executionStatus: "running",
      })),
    },
    execution: { getAttempt: vi.fn(() => ({ state: "running" })) },
    conversationExists: vi.fn(() => true),
  };
  return { artifactRoot, manifest, stores };
}

describe("hidden-view probe provenance manifest", () => {
  it("requires exact six independent scenario scopes and validates them against live stores", async () => {
    const { artifactRoot, manifest, stores } = await fixture();
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));
    await expect(
      validateHiddenViewProbeProvenanceManifest({
        artifactRoot,
        manifest: read,
        stores: stores as never,
      }),
    ).resolves.toBeUndefined();
    expect(stores.ledger.getRun).toHaveBeenCalledTimes(12);
    expect(stores.execution.getAttempt).toHaveBeenCalledTimes(6);
  });

  it("rejects stopContract as forbidden pre-execution input", async () => {
    const { manifest } = await fixture();
    expect(() =>
      readHiddenViewProbeProvenanceManifest({
        ...structuredClone(manifest),
        stopContract: { closeHostingTabStopsCapture: true },
      }),
    ).toThrow(/stopContract is forbidden/);
  });

  it("rejects a probe-controlled run that imitates origin-session user selection", async () => {
    const { artifactRoot, manifest, stores } = await fixture();
    stores.ledger.getRun.mockImplementationOnce((scope) => ({
      ...scope,
      originMessageId: "origin-message",
      workspaceId: "workspace",
      mode: "review",
      environmentProfileId: "environment",
      policySnapshotId: "policy",
      modelSelection: {
        providerId: "provider",
        modelId: "model",
        effortId: "effort",
        source: "origin-session-user-selection",
        fallback: "forbidden",
      },
      sourceSnapshotId: scope.sourceSnapshotId,
      childSessionId: scope.sessionScope,
      executionStatus: "running",
    }));
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));

    await expect(
      validateHiddenViewProbeProvenanceManifest({
        artifactRoot,
        manifest: read,
        stores: stores as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("rejects a stale manifest that does not match the persisted ReviewRun scope", async () => {
    const { artifactRoot, manifest, stores } = await fixture();
    manifest.scenarios[0]!.provenance.modelSelection.modelId = "stale-model";
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));
    await expect(
      validateHiddenViewProbeProvenanceManifest({
        artifactRoot,
        manifest: read,
        stores: stores as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("rejects reused ReviewRun scope across scenarios before execution", async () => {
    const { artifactRoot, manifest } = await fixture();
    manifest.scenarios[1]!.scope = structuredClone(manifest.scenarios[0]!.scope);
    expect(() => readHiddenViewProbeProvenanceManifest(structuredClone(manifest))).not.toThrow();
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));
    const stores = (await fixture()).stores;
    await expect(
      validateHiddenViewProbeProvenanceManifest({
        artifactRoot,
        manifest: read,
        stores: stores as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("rejects snapshot ids that do not resolve to canonical persisted artifacts by default", async () => {
    const { artifactRoot, manifest, stores } = await fixture();
    const digestSource = `sha256:${"a".repeat(64)}`;
    const digestContext = `sha256:${"c".repeat(64)}`;
    for (const scenario of manifest.scenarios) scenario.scope.sourceSnapshotId = digestSource;
    stores.ledger.getRun.mockImplementation((scope) => ({
      ...scope,
      originMessageId: "origin-message",
      workspaceId: "workspace",
      mode: "review",
      environmentProfileId: "environment",
      policySnapshotId: "policy",
      modelSelection: {
        providerId: "provider",
        modelId: "model",
        effortId: "effort",
        source: "origin-session-probe-controlled",
        fallback: "forbidden",
      },
      sourceSnapshotId: scope.sourceSnapshotId,
      contextSnapshotId: digestContext,
      childSessionId: scope.sessionScope,
      executionStatus: "running",
    }));
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));

    await expect(
      validateHiddenViewProbeProvenanceManifest({
        artifactRoot,
        manifest: read,
        stores: stores as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });

  it("rejects unsupported or file-only provenance shapes", () => {
    expect(() => readHiddenViewProbeProvenanceManifest({ schemaVersion: 1 })).toThrow(
      /unsupported provenance manifest/,
    );
  });
});
