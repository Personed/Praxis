// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useManagedProcesses } from "./useManagedProcesses";

function Probe() {
  useManagedProcesses({});
  return null;
}

describe("useManagedProcesses event-vs-poll oracle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as { modus?: unknown }).modus;
  });

  it("refreshes immediately on the change event before the 3s safety poll", async () => {
    let onChangedListener: (() => void) | undefined;
    const list = vi.fn(async () => []);
    const kill = vi.fn(async () => true);
    const onChanged = vi.fn((listener: () => void) => {
      onChangedListener = listener;
      return () => {
        onChangedListener = undefined;
      };
    });
    Object.defineProperty(window, "modus", {
      configurable: true,
      value: { process: { list, kill, onChanged } },
    });

    render(<Probe />);
    await act(async () => Promise.resolve());
    expect(list).toHaveBeenCalledTimes(1);

    await act(async () => {
      onChangedListener?.();
      await Promise.resolve();
    });
    expect(list).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(2_999);
      await Promise.resolve();
    });
    expect(list).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(list).toHaveBeenCalledTimes(3);
  });
});
