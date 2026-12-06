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
  configureKiriRuntimePreparationProbeControl,
  ensureKiriRuntimeReady,
  exportKiriRuntimeDiagnostics,
  getKiriRuntimeOperation,
  readKiriRuntimeEvents,
  retryKiriRuntimeOperation,
  waitForKiriRuntimeReady,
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

const admission = {
  requestId: "request-1",
  consumerId: "review:1",
  installationId: "installation-1",
  compatibleProfileKey: "linux-x64/reviewer-profile-v1",
  platform: "linux-x64",
  ownership: "managed" as const,
};

const detecting = {
  ...operation,
  stage: "detect",
  artifactVersion: "",
  artifactDigest: "",
  manifestSelected: "",
};

const ready = { ...operation, state: "ready", stage: "verify_capabilities" };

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
    await expect(ensureKiriRuntimeReady(admission)).resolves.toEqual(operation);
    expect(mocks.endpoints).toEqual([{ port: 12345, token: "secret" }]);
    expect(mocks.invoke).toHaveBeenCalledWith("ensureReady", admission, undefined);
  });

  it("accepts admission before artifact selection and waits on the shared operation", async () => {
    mocks.invoke
      .mockResolvedValueOnce({ ...detecting, requestId: "shared-original" })
      .mockResolvedValueOnce(ready);
    await expect(waitForKiriRuntimeReady(admission)).resolves.toEqual(ready);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      1,
      "ensureReady",
      admission,
      expect.any(AbortSignal),
    );
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      2,
      "getOperation",
      { operationId: operation.operationId },
      expect.any(AbortSignal),
    );
  });

  it("returns the persisted blocker and rejects readiness with incomplete provenance", async () => {
    const blocked = { ...detecting, state: "needs_system_action" };
    mocks.invoke.mockResolvedValueOnce(blocked);
    await expect(waitForKiriRuntimeReady(admission)).resolves.toEqual(blocked);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    mocks.invoke.mockResolvedValueOnce({ ...ready, artifactDigest: "" });
    await expect(waitForKiriRuntimeReady(admission)).rejects.toThrow(/malformed ensureReady/);
  });

  it("refuses to follow an operation from another profile or identity", async () => {
    mocks.invoke.mockResolvedValueOnce({ ...detecting, compatibleProfileKey: "other-profile" });
    await expect(waitForKiriRuntimeReady(admission)).rejects.toThrow(
      /different preparation profile/,
    );
    mocks.invoke
      .mockResolvedValueOnce(detecting)
      .mockResolvedValueOnce({ ...ready, operationId: "other-operation" });
    await expect(waitForKiriRuntimeReady(admission)).rejects.toThrow(
      /admitted preparation operation/,
    );
  });

  it("uses the probe-bounded override through the same internal preparation deadline", async () => {
    mocks.invoke.mockResolvedValueOnce(detecting);
    const started = Date.now();
    await expect(waitForKiriRuntimeReady(admission, undefined, 100)).rejects.toThrow(
      /did not settle before the deadline/,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("stops polling when the waiting consumer aborts", async () => {
    const abort = new AbortController();
    mocks.invoke.mockImplementationOnce(async () => {
      abort.abort();
      return detecting;
    });
    await expect(waitForKiriRuntimeReady(admission, abort.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("sends the bounded preparation stall control over the real reverse-RPC contract", async () => {
    const input = {
      mode: "stall_before_acquire" as const,
      controlId: "control-timeout-1",
      installationId: "installation-1",
      compatibleProfileKey: "linux-x64/reviewer-profile-v1",
      stallMs: 1_500,
    };
    const outcome = { ...input, oneShot: true as const };
    mocks.invoke.mockResolvedValueOnce(outcome);
    await expect(configureKiriRuntimePreparationProbeControl(input)).resolves.toEqual(outcome);
    expect(mocks.invoke).toHaveBeenLastCalledWith(
      "configurePreparationProbeControl",
      input,
      undefined,
    );

    await expect(
      configureKiriRuntimePreparationProbeControl({ ...input, stallMs: 120_001 }),
    ).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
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
