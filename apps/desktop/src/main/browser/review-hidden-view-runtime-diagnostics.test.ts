import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { exportHiddenViewRuntimeDiagnostics } from "./review-hidden-view-runtime-diagnostics";

function operation(operationId: string) {
  return {
    schemaVersion: 1 as const,
    requestId: `request-${operationId}`,
    operationId,
    installationId: "installation",
    consumerId: "consumer",
    contractRevision: "rev004-contract-v1",
    state: "ready",
    stage: "verify_capabilities",
    platform: "linux-x64",
    artifactVersion: "1",
    artifactDigest: "a".repeat(64),
    manifestSelected: "manifest",
    ownership: "managed" as const,
    checkpointId: "checkpoint",
    eventSequence: 1,
    diagnosticRefs: [],
    compatibleProfileKey: "profile",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe("exportHiddenViewRuntimeDiagnostics", () => {
  it("exports each observed operation inside the artifact root and writes an index", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-diagnostics-"));
    const exportOperation = vi.fn(async (operationId: string, directory: string) => {
      mkdirSync(directory, { recursive: true });
      const path = join(directory, `${operationId}.json`);
      writeFileSync(path, "{}");
      return { path, externalSharing: false as const };
    });
    const result = await exportHiddenViewRuntimeDiagnostics({
      artifactRoot: root,
      operations: [operation("op-1"), operation("op-1"), operation("op-2")],
      exportOperation: exportOperation as never,
    });
    expect(result).toBe("supporting/runtime-diagnostics/index.json");
    expect(exportOperation).toHaveBeenCalledTimes(2);
  });

  it("fails closed without observed operations or on escaping exports", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-diagnostics-"));
    await expect(
      exportHiddenViewRuntimeDiagnostics({ artifactRoot: root, operations: [] }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    await expect(
      exportHiddenViewRuntimeDiagnostics({
        artifactRoot: root,
        operations: [operation("op-1")],
        exportOperation: vi.fn(async () => ({
          path: "/tmp/outside.json",
          externalSharing: false as const,
        })) as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });
});
