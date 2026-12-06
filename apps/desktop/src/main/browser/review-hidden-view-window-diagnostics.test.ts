import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { exportHiddenViewDriverWindowDisplayDiagnostics } from "./review-hidden-view-window-diagnostics";

describe("exportHiddenViewDriverWindowDisplayDiagnostics", () => {
  it("writes factual native window diagnostics inside the artifact root", async () => {
    const root = mkdtempSync(join(tmpdir(), "window-diagnostics-"));
    const result = await exportHiddenViewDriverWindowDisplayDiagnostics({
      artifactRoot: root,
      virtualWindow: {},
      fixtureUrl: "http://127.0.0.1/fixture",
      env: { XDG_SESSION_TYPE: "x11" },
      getWindowState: vi.fn(async () => ({ minimized: false, visible: true })) as never,
    });
    expect(result).toBe("supporting/driver-window-display-diagnostics.json");
    const document = JSON.parse(readFileSync(join(root, result), "utf8"));
    expect(document.nativeWindowState).toEqual({ minimized: false, visible: true });
    expect(document.realVirtualWindowAvailable).toBe(true);
  });

  it("fails closed without the real virtual window", async () => {
    const root = mkdtempSync(join(tmpdir(), "window-diagnostics-"));
    await expect(
      exportHiddenViewDriverWindowDisplayDiagnostics({
        artifactRoot: root,
        virtualWindow: undefined,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });
});
