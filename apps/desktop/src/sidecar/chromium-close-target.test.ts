import { describe, expect, it, vi } from "vitest";

import { ChromiumManager } from "./chromium";

describe("ChromiumManager.closeTarget", () => {
  it("requires close acknowledgement and independent absence from the live target inventory", async () => {
    const manager = new ChromiumManager();
    const send = vi.fn(async (method: string) => {
      if (method === "Target.closeTarget") return { success: true };
      if (method === "Target.getTargets") return { targetInfos: [] };
      throw new Error(`unexpected CDP method ${method}`);
    });
    (manager as unknown as { conn: unknown }).conn = { isClosed: false, send };

    await expect(manager.closeTarget("target-1")).resolves.toBeUndefined();
    expect(send.mock.calls.map(([method]) => method)).toEqual([
      "Target.closeTarget",
      "Target.getTargets",
    ]);
  });

  it("rejects an unacknowledged close instead of claiming factual removal", async () => {
    const manager = new ChromiumManager();
    (manager as unknown as { conn: unknown }).conn = {
      isClosed: false,
      send: vi.fn(async () => ({ success: false })),
    };

    await expect(manager.closeTarget("target-1")).rejects.toThrow("not acknowledged factually");
  });

  it("rejects malformed target inventory instead of treating ambiguity as removal", async () => {
    const manager = new ChromiumManager();
    (manager as unknown as { conn: unknown }).conn = {
      isClosed: false,
      send: vi.fn(async (method: string) =>
        method === "Target.closeTarget" ? { success: true } : {},
      ),
    };

    await expect(manager.closeTarget("target-1")).rejects.toThrow("target inventory was malformed");
  });
});
