import { beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "../../../../../crates/modus-terminal-core/tests/fixtures/reverse-endpoint.json";

import { terminalReverseEndpointFromEnv } from "./terminal-reverse-owner";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  close: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("../../sidecar/reverse-rpc", () => ({
  ReverseRpcClient: class {
    invoke = mocks.invoke;
    close = mocks.close;
  },
}));

vi.mock("../process/managed-process-bus", () => ({
  publishManagedProcessChange: mocks.publish,
}));

function setReverseEnv(): void {
  process.env.MODUS_TERMINAL_REVERSE_PORT = "43123";
  process.env.MODUS_TERMINAL_REVERSE_TOKEN = "token";
}

async function importOwner() {
  return await import("./terminal-reverse-owner");
}

async function rolloutDiagnostics() {
  const diagnostics = await import("./terminal-rollout-diagnostics");
  return diagnostics.terminalRolloutDiagnostics();
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function pendingLifecycle() {
  return new Promise(() => {});
}

describe("terminalReverseEndpointFromEnv parity fixture", () => {
  it.each(fixture.cases)("$name", (row) => {
    const call = () =>
      terminalReverseEndpointFromEnv(row.portValue ?? undefined, row.token ?? undefined);
    if (row.expected?.error) expect(call).toThrow(row.expected.error);
    else expect(call()).toEqual(row.expected ?? undefined);
  });
});

describe("terminalReverseOperationsFromEnv lifecycle bridge", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    const diagnostics = await import("./terminal-rollout-diagnostics");
    diagnostics.resetTerminalRolloutDiagnosticsForTest();
    delete process.env.MODUS_TERMINAL_REVERSE_PORT;
    delete process.env.MODUS_TERMINAL_REVERSE_TOKEN;
  });

  it("stays inert without reverse environment", async () => {
    const { terminalReverseOperationsFromEnv } = await importOwner();
    expect(terminalReverseOperationsFromEnv()).toBeUndefined();
    await flushMicrotasks();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("initializes the generation cursor before long-polling", async () => {
    mocks.invoke
      .mockImplementationOnce(async () => ({ generation: 4, changed: false }))
      .mockImplementationOnce(pendingLifecycle);
    setReverseEnv();
    const { terminalReverseOperationsFromEnv } = await importOwner();

    expect(terminalReverseOperationsFromEnv()).toBeDefined();
    await flushMicrotasks();

    expect(mocks.invoke).toHaveBeenNthCalledWith(
      1,
      "terminal.lifecycle_events",
      { timeoutMs: 30_000 },
      undefined,
    );
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      2,
      "terminal.lifecycle_events",
      { sinceGeneration: 4, timeoutMs: 30_000 },
      undefined,
    );
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect((await rolloutDiagnostics()).lifecycle).toMatchObject({
      initialized: true,
      generation: 4,
      cursor: 4,
      initialPublications: 1,
      subsequentPublications: 0,
    });
    expect((await rolloutDiagnostics()).routes["rust-reverse"].lifecycle).toBe(2);
  });

  it("publishes the initial synchronization and later generation changes", async () => {
    mocks.invoke
      .mockImplementationOnce(async () => ({ generation: 4, changed: false }))
      .mockImplementationOnce(async () => ({ generation: 5, changed: true }))
      .mockImplementationOnce(pendingLifecycle);
    setReverseEnv();
    const { terminalReverseOperationsFromEnv } = await importOwner();

    terminalReverseOperationsFromEnv();
    terminalReverseOperationsFromEnv();
    await flushMicrotasks();

    expect(mocks.invoke).toHaveBeenCalledTimes(3);
    expect(mocks.publish).toHaveBeenCalledTimes(2);
    expect((await rolloutDiagnostics()).lifecycle).toMatchObject({
      generation: 5,
      cursor: 5,
      initialPublications: 1,
      subsequentPublications: 1,
    });
  });

  it("keeps the startup endpoint captured when process env is scrubbed", async () => {
    mocks.invoke.mockImplementation(pendingLifecycle);
    setReverseEnv();
    const { terminalReverseOperationsFromEnv } = await importOwner();

    const operations = terminalReverseOperationsFromEnv();
    await flushMicrotasks(4);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    delete process.env.MODUS_TERMINAL_REVERSE_PORT;
    delete process.env.MODUS_TERMINAL_REVERSE_TOKEN;
    expect(terminalReverseOperationsFromEnv()).toBe(operations);
    await flushMicrotasks(4);

    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("survives the production import order where electron-shim scrubs first", async () => {
    mocks.invoke.mockImplementation(pendingLifecycle);
    setReverseEnv();

    await import("../../sidecar/electron-shim");
    expect(process.env.MODUS_TERMINAL_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_TERMINAL_REVERSE_TOKEN).toBeUndefined();

    const { terminalReverseOperationsFromEnv } = await importOwner();
    expect(terminalReverseOperationsFromEnv()).toBeDefined();
    await flushMicrotasks(4);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("retries after errors with backoff without resetting the cursor", async () => {
    vi.useFakeTimers();
    try {
      mocks.invoke
        .mockImplementationOnce(async () => ({ generation: 4, changed: false }))
        .mockImplementationOnce(async () => {
          throw new Error("connection closed");
        })
        .mockImplementationOnce(pendingLifecycle);
      setReverseEnv();
      const { terminalReverseOperationsFromEnv } = await importOwner();

      terminalReverseOperationsFromEnv();
      await flushMicrotasks();
      expect(mocks.invoke).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(500);
      await flushMicrotasks();

      expect(mocks.invoke).toHaveBeenNthCalledWith(
        3,
        "terminal.lifecycle_events",
        { sinceGeneration: 4, timeoutMs: 30_000 },
        undefined,
      );
      expect((await rolloutDiagnostics()).lifecycle).toMatchObject({
        cursor: 4,
        errors: 1,
        lastErrorKind: "Error",
        lastBackoffMs: 500,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
