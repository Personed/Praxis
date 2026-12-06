import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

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

function fixture() {
  const artifactRoot = mkdtempSync(join(tmpdir(), "probe-provenance-"));
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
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
        sourceSnapshotId: `source-snapshot-${index}`,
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
    const { artifactRoot, manifest, stores } = fixture();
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

  it("rejects stopContract as forbidden pre-execution input", () => {
    const { manifest } = fixture();
    expect(() =>
      readHiddenViewProbeProvenanceManifest({
        ...structuredClone(manifest),
        stopContract: { closeHostingTabStopsCapture: true },
      }),
    ).toThrow(/stopContract is forbidden/);
  });

  it("rejects a probe-controlled run that imitates origin-session user selection", async () => {
    const { artifactRoot, manifest, stores } = fixture();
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
    const { artifactRoot, manifest, stores } = fixture();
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
    const { artifactRoot, manifest } = fixture();
    manifest.scenarios[1]!.scope = structuredClone(manifest.scenarios[0]!.scope);
    expect(() => readHiddenViewProbeProvenanceManifest(structuredClone(manifest))).not.toThrow();
    const read = readHiddenViewProbeProvenanceManifest(structuredClone(manifest));
    const stores = fixture().stores;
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
