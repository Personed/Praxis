import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import redactionFixture from "../../browser/cdp/fixtures/cdp-event-redaction.json";
import { CdpSession } from "../../browser/cdp/session";
import { registerBrowserTools } from "./browser-tools";
import { toolRegistry } from "./registry";

const mocks = vi.hoisted(() => ({
  closeTab: vi.fn(),
  emitBrowserEvent: vi.fn(),
  resolveTab: vi.fn(),
  selectTab: vi.fn(),
  tabsForWorkspace: vi.fn(),
}));

vi.mock("../../browser/tab-store", () => mocks);

vi.mock("./tool-context", () => ({
  resolveAgentToolContext: () => ({
    workspaceId: "workspace-1",
    sessionId: "session-1",
    cwd: "C:/repo",
  }),
}));

function eventingWebContents(): {
  webContents: WebContents;
  emitMessage: (method: string, params?: Record<string, unknown>, sessionId?: string) => void;
} {
  let attached = false;
  const listeners: Array<
    (event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) => void
  > = [];
  const debug = {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    detach: () => {
      attached = false;
    },
    on: (event: string, listener: unknown) => {
      if (event === "message") {
        listeners.push(listener as (typeof listeners)[number]);
      }
    },
    sendCommand: vi.fn(async () => ({})),
  };
  return {
    webContents: { debugger: debug } as unknown as WebContents,
    emitMessage: (method, params = {}, sessionId) => {
      for (const listener of listeners) {
        listener({}, method, params, sessionId);
      }
    },
  };
}

describe("browser_events typed redaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("serializes only projections and never the synthetic secret-bearing raw payload", async () => {
    const { webContents, emitMessage } = eventingWebContents();
    const cdp = new CdpSession(webContents);
    await cdp.attach();
    mocks.resolveTab.mockReturnValue({
      workspaceId: "workspace-1",
      info: { id: "tab-1" },
      agentControlOwners: new Set<string>(),
      visual: { engage: vi.fn(), release: vi.fn() },
      cdp,
    });

    registerBrowserTools();
    const tool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((definition) => definition.name === "browser_events");
    if (!tool?.execute) throw new Error("Missing browser_events tool");

    for (const event of redactionFixture.events) {
      emitMessage(event.method, event.params);
    }

    const result = await tool.execute("call-redaction", { viewId: "tab-1" }, undefined, undefined, {
      cwd: "C:/repo",
    } as never);
    const text = result?.content[0]?.type === "text" ? result.content[0].text : "";
    const events = JSON.parse(text) as Record<string, unknown>[];

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual(
      expect.objectContaining({
        method: "Network.requestWillBeSent",
        kind: "network",
        url: "https://example.com/api/resource",
        requestMethod: "POST",
      }),
    );
    for (const marker of redactionFixture.secretMarkers) {
      expect(text).not.toContain(marker);
    }
    for (const forbiddenKey of [
      "headers",
      "postData",
      "body",
      "sessionId",
      "frameId",
      "requestId",
      "Cookie",
      "Authorization",
    ]) {
      expect(text).not.toContain(forbiddenKey);
    }
  });
});
