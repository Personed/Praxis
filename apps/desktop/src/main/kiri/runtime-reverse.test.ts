import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captured: vi.fn<() => { port: string | undefined; token: string | undefined }>(() => ({
    port: "12345",
    token: "secret",
  })),
  invoke: vi.fn(),
  close: vi.fn(),
  endpoints: [] as unknown[],
}));

vi.mock("../../sidecar/electron-shim", () => ({
  capturedKiriRuntimeReverseEnv: mocks.captured,
}));

vi.mock("../../sidecar/reverse-rpc", () => ({
  ReverseRpcClient: class {
    constructor(endpoint: unknown) {
      mocks.endpoints.push(endpoint);
    }
    invoke = mocks.invoke;
    close = mocks.close;
  },
}));

import {
  cancelKiriRuntimeConsumer,
  closeKiriRuntimeReverseClient,
  ensureKiriRuntimeReady,
  exportKiriRuntimeDiagnostics,
  getKiriRuntimeOperation,
  readKiriRuntimeEvents,
  retryKiriRuntimeOperation,
} from "./runtime-reverse";

const operation = {
  schemaVersion: 1,
  requestId: "request-1",
  operationId: "operation-1",
  installationId: "installation-1",
  consumerId: "consumer-1",
  contractRevision: "2026-12-05-rev004-runtime-manager-contract",
  state: "preparing",
  stage: "download",
  platform: "linux-x64",
  artifactVersion: "0.3.0",
  artifactDigest: "a".repeat(64),
  manifestSelected: "matrix#linux-x64",
  ownership: "managed",
  checkpointId: "checkpoint-1",
  eventSequence: 3,
  diagnosticRefs: [],
  compatibleProfileKey: "linux-x64/reviewer-profile-v1",
  createdAt: "2026-12-05T00:00:00Z",
  updatedAt: "2026-12-05T00:00:01Z",
};

describe("Kiri RuntimeManager reverse-RPC consumer", () => {
  beforeEach(() => {
    closeKiriRuntimeReverseClient();
    mocks.invoke.mockReset();
    mocks.close.mockClear();
    mocks.endpoints.length = 0;
    mocks.captured.mockReturnValue({ port: "12345", token: "secret" });
  });

  it("invokes ensureReady with the complete camelCase contract", async () => {
    mocks.invoke.mockResolvedValue(operation);
    const input = {
      requestId: "request-1",
      consumerId: "review:1",
      installationId: "installation-1",
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
      platform: "linux-x64",
      artifactVersion: "0.3.0",
      artifactDigest: "a".repeat(64),
      manifestSelected: "matrix#linux-x64",
      ownership: "managed" as const,
    };

    await expect(ensureKiriRuntimeReady(input)).resolves.toEqual(operation);
    expect(mocks.endpoints).toEqual([{ port: 12345, token: "secret" }]);
    expect(mocks.invoke).toHaveBeenCalledWith("ensureReady", input, undefined);
  });

  it("validates every contract response and preserves null absence", async () => {
    mocks.invoke.mockResolvedValueOnce(null);
    await expect(getKiriRuntimeOperation("operation-1")).resolves.toBeNull();
    expect(mocks.invoke).toHaveBeenLastCalledWith(
      "getOperation",
      { operationId: "operation-1" },
      undefined,
    );

    mocks.invoke.mockResolvedValueOnce([
      { sequence: 1, type: "operation.started", payload: {}, createdAt: "now" },
    ]);
    await expect(readKiriRuntimeEvents("operation-1", 0)).resolves.toHaveLength(1);

    mocks.invoke.mockResolvedValueOnce({
      outcome: "outcome_unknown",
      consumerId: "consumer-1",
      operationId: "operation-1",
      cancelIntentPersisted: true,
      stopSharedInstallation: true,
      observedCancellation: false,
      automaticCleanupReplayAllowed: false,
    });
    await expect(cancelKiriRuntimeConsumer("consumer-1")).resolves.toMatchObject({
      stopSharedInstallation: true,
    });

    mocks.invoke.mockResolvedValueOnce(operation);
    await expect(retryKiriRuntimeOperation("operation-1")).resolves.toEqual(operation);

    mocks.invoke.mockResolvedValueOnce({ path: "/tmp/diagnostics.json", externalSharing: false });
    await expect(exportKiriRuntimeDiagnostics("operation-1", "/tmp")).resolves.toEqual({
      path: "/tmp/diagnostics.json",
      externalSharing: false,
    });
  });

  it("fails closed on malformed payloads, invalid input, and missing bridge configuration", async () => {
    mocks.invoke.mockResolvedValue({ ...operation, state: "" });
    await expect(getKiriRuntimeOperation("operation-1")).rejects.toThrow(/malformed getOperation/);

    await expect(
      ensureKiriRuntimeReady({
        ...operation,
        requestId: "",
        consumerId: "consumer-1",
        ownership: "managed",
      } as never),
    ).rejects.toThrow();

    closeKiriRuntimeReverseClient();
    mocks.captured.mockReturnValue({ port: undefined, token: undefined });
    await expect(getKiriRuntimeOperation("operation-1")).rejects.toThrow(/not configured/);
  });
});
