import { describe, expect, it, vi } from "vitest";
import type { TrustedSenderEvent } from "./trusted-sender";

vi.mock("../fast-codebase/codegraph-auto-sync", () => ({ scheduleCodeGraphAutoSync: vi.fn() }));

describe("workspace:select shadow IPC registration", () => {
  it("keeps the legacy per-sender selection map and CodeGraph warmup", async () => {
    const { registerWorkspaceSelectIpcHandler } = await import("./project-memory-ipc");
    const { registerTrustedSender, assertTrustedSender } = await import("./trusted-sender");
    const { getSelectedWorkspace } = await import("./workspace-selection");
    const { scheduleCodeGraphAutoSync } = await import("../fast-codebase/codegraph-auto-sync");
    const handlers = new Map<string, (event: TrustedSenderEvent, input?: unknown) => unknown>();
    const ipcMain = {
      handle: vi.fn(
        (channel: string, handler: (event: TrustedSenderEvent, input?: unknown) => unknown) =>
          handlers.set(channel, handler),
      ),
    };
    registerWorkspaceSelectIpcHandler(ipcMain, assertTrustedSender, (id) =>
      ["project-a", "project-b"].includes(id),
    );
    expect([...handlers.keys()]).toEqual(["workspace:select"]);
    const sender = { mainFrame: { url: "file:///a.html" } };
    const unregister = registerTrustedSender(sender, "file:///a.html");
    const event = { sender, senderFrame: sender.mainFrame };
    const select = handlers.get("workspace:select");

    select?.(event, { workspaceId: " project-a " });
    expect(getSelectedWorkspace(sender)).toBe("project-a");
    expect(scheduleCodeGraphAutoSync).toHaveBeenCalledWith({
      workspaceId: "project-a",
      reason: "workspace_select",
    });
    expect(() => select?.(event, { workspaceId: "missing" })).toThrow("Workspace not found.");
    expect(getSelectedWorkspace(sender)).toBe("project-a");
    expect(() => select?.(event, { workspaceId: "project-b", extra: true })).toThrow(
      "Invalid IPC payload",
    );
    select?.(event, { workspaceId: "modus-inbox-chats" });
    expect(getSelectedWorkspace(sender)).toBeUndefined();
    select?.(event, { workspaceId: "project-b" });
    select?.(event, {});
    expect(getSelectedWorkspace(sender)).toBeUndefined();
    expect(scheduleCodeGraphAutoSync).toHaveBeenCalledTimes(2);
    expect(() =>
      select?.({ senderFrame: { url: "https://attacker.invalid/" } }, { workspaceId: "project-a" }),
    ).toThrow("Blocked IPC call from untrusted renderer frame.");
    unregister();
  });
});
