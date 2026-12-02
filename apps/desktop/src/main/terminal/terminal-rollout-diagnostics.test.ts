import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordTerminalLifecycleError,
  recordTerminalLifecycleResult,
  recordTerminalRoute,
  resetTerminalRolloutDiagnosticsForTest,
  terminalRolloutDiagnostics,
} from "./terminal-rollout-diagnostics";

describe("terminal rollout diagnostics", () => {
  beforeEach(() => {
    resetTerminalRolloutDiagnosticsForTest();
    vi.restoreAllMocks();
  });

  it("counts operation routes without payloads and logs bounded milestones", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    recordTerminalRoute("rust-reverse", "read");
    recordTerminalRoute("legacy-ts", "read");
    for (let index = 0; index < 24; index += 1) {
      recordTerminalRoute("rust-reverse", "read");
    }

    const snapshot = terminalRolloutDiagnostics();
    expect(snapshot.routes["rust-reverse"].read).toBe(25);
    expect(snapshot.routes["legacy-ts"].read).toBe(1);
    expect(info).toHaveBeenCalledWith(
      "[terminal-rollout] route=rust-reverse operation=read count=1",
    );
    expect(info).toHaveBeenCalledWith("[terminal-rollout] route=legacy-ts operation=read count=1");
    expect(info).toHaveBeenCalledWith(
      "[terminal-rollout] route=rust-reverse operation=read count=25",
    );
    expect(JSON.stringify(snapshot)).not.toMatch(/command|cwd|output|token|path/i);
  });

  it("keeps bounded lifecycle metadata for initialization, publication, errors and recovery", () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    recordTerminalLifecycleResult({
      generation: 4,
      changed: false,
      publishKind: "initial",
      recovered: false,
      initialSync: true,
    });
    recordTerminalLifecycleError(new TypeError("details intentionally not recorded"), 500);
    recordTerminalLifecycleResult({
      generation: 5,
      changed: true,
      publishKind: "subsequent",
      recovered: true,
      initialSync: false,
    });

    const snapshot = terminalRolloutDiagnostics();
    expect(snapshot.lifecycle).toMatchObject({
      initialized: true,
      generation: 5,
      cursor: 5,
      polls: 2,
      initialPublications: 1,
      subsequentPublications: 1,
      errors: 1,
      recoveries: 1,
      lastErrorKind: "TypeError",
      lastBackoffMs: 500,
    });
    expect(warn).toHaveBeenCalledWith(
      "[terminal-rollout] lifecycle error kind=TypeError backoffMs=500",
    );
    expect(JSON.stringify(snapshot)).not.toContain("details intentionally not recorded");
  });

  it("bounds the lifecycle ring while preserving latest metadata", () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    for (let generation = 1; generation <= 30; generation += 1) {
      recordTerminalLifecycleResult({
        generation,
        changed: generation > 1,
        publishKind: generation === 1 ? "initial" : "subsequent",
        recovered: false,
        initialSync: generation === 1,
      });
    }

    const snapshot = terminalRolloutDiagnostics();
    expect(snapshot.recentLifecycleEvents).toHaveLength(20);
    expect(snapshot.recentLifecycleEvents.at(-1)).toMatchObject({
      type: "published",
      generation: 30,
      cursor: 30,
      publishKind: "subsequent",
    });
    expect(snapshot.lifecycle.polls).toBe(30);
  });
});
