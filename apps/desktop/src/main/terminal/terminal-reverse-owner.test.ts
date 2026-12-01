import { beforeEach, describe, expect, it, vi } from "vitest";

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

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function pendingLifecycle() {
  return new Promise(() => {});
}

describe("terminalReverseOperationsFromEnv lifecycle bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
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
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("publishes only after the cursor is initialized and the generation changes", async () => {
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
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("restarts the bridge when the same reverse key is recreated", async () => {
    mocks.invoke.mockImplementation(pendingLifecycle);
    setReverseEnv();
    const { terminalReverseOperationsFromEnv } = await importOwner();

    terminalReverseOperationsFromEnv();
    await flushMicrotasks(4);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    delete process.env.MODUS_TERMINAL_REVERSE_PORT;
    delete process.env.MODUS_TERMINAL_REVERSE_TOKEN;
    expect(terminalReverseOperationsFromEnv()).toBeUndefined();
    setReverseEnv();
    terminalReverseOperationsFromEnv();
    await flushMicrotasks(4);

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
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
    } finally {
      vi.useRealTimers();
    }
  });
});
