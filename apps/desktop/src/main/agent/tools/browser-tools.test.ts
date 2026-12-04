import { beforeEach, describe, expect, it, vi } from "vitest";
import { CDP_METHOD_CATALOG_AUDITED_CHROMIUM } from "../../browser/cdp/cdp-method-catalog";
import { assertCdpTransportCommandAllowed } from "../../browser/cdp/cdp-policy";
import { registerBrowserTools } from "./browser-tools";
import { toolRegistry } from "./registry";

const mocks = vi.hoisted(() => ({
  closeBrowserTab: vi.fn(),
  createBrowserTab: vi.fn(),
  drainBrowserEvents: vi.fn(),
  engageAgentBrowser: vi.fn(),
  listBrowserTabs: vi.fn(),
  selectBrowserTab: vi.fn(),
  sendBrowserCdp: vi.fn(),
  takeBrowserScreenshot: vi.fn(),
  takeBrowserSnapshot: vi.fn(),
}));

vi.mock("../../browser/browser-service", () => mocks);

vi.mock("./tool-context", () => ({
  resolveAgentToolContext: () => ({
    workspaceId: "workspace-1",
    sessionId: "session-1",
    cwd: "C:/repo",
  }),
}));

function loadTool(name: string) {
  registerBrowserTools();
  const tool = toolRegistry.getCustomToolDefinitions("chat").find((definition) => {
    return definition.name === name;
  });
  if (!tool) {
    throw new Error(`Missing tool ${name}`);
  }
  return tool;
}

type BrowserTool = ReturnType<typeof loadTool>;
type BrowserToolExecute = NonNullable<BrowserTool["execute"]>;

function toolCtx(): Parameters<BrowserToolExecute>[4] {
  return { cwd: "C:/repo" } as Parameters<BrowserToolExecute>[4];
}

describe("browser agent tools", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) {
      mock.mockReset();
    }
  });

  it("passes raw CDP method, params, target, and session id through", async () => {
    mocks.sendBrowserCdp.mockResolvedValueOnce({ result: { value: 2 } });
    const tool = loadTool("browser_cdp");

    const result = await tool.execute?.(
      "call-1",
      {
        viewId: "tab-1",
        method: "Runtime.evaluate",
        params: { expression: "1 + 1" },
        sessionId: "child",
      },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(mocks.sendBrowserCdp).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", tabId: "tab-1" },
      "Runtime.evaluate",
      { expression: "1 + 1" },
      "child",
      undefined,
      "session-1",
    );
    expect(mocks.engageAgentBrowser).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", tabId: "tab-1" },
      "session-1",
    );
    expect(result?.content).toEqual([
      { type: "text", text: '{\n  "result": {\n    "value": 2\n  }\n}' },
    ]);
  });

  it("does not swallow CDP errors", async () => {
    mocks.sendBrowserCdp.mockRejectedValueOnce(new Error("CDP failed"));
    const tool = loadTool("browser_cdp");

    await expect(
      tool.execute?.(
        "call-1",
        { method: "Runtime.evaluate", params: { expression: "throw new Error()" } },
        new AbortController().signal,
        undefined,
        toolCtx(),
      ),
    ).rejects.toThrow("CDP failed");
  });

  it("drains browser events once", async () => {
    mocks.drainBrowserEvents
      .mockReturnValueOnce([{ method: "Page.loadEventFired", kind: "navigation", at: "now" }])
      .mockReturnValueOnce([]);
    const tool = loadTool("browser_events");

    const first = await tool.execute?.(
      "call-1",
      { viewId: "tab-1" },
      undefined,
      undefined,
      toolCtx(),
    );
    const second = await tool.execute?.(
      "call-2",
      { viewId: "tab-1" },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(first?.content[0]).toEqual(
      expect.objectContaining({ text: expect.stringContaining("Page.loadEventFired") }),
    );
    expect(second?.content).toEqual([{ type: "text", text: "No browser events." }]);
    expect(mocks.engageAgentBrowser).toHaveBeenNthCalledWith(
      2,
      { workspaceId: "workspace-1", tabId: "tab-1" },
      "session-1",
    );
  });

  it("returns screenshot pixels as an image block", async () => {
    mocks.takeBrowserScreenshot.mockResolvedValueOnce({
      path: "C:/tmp/shot.png",
      width: 800,
      height: 600,
      imageWidth: 1000,
      imageHeight: 750,
      deviceScaleFactor: 1.25,
      base64: "abc",
    });
    const tool = loadTool("browser_screenshot");

    const result = await tool.execute?.(
      "call-1",
      { viewId: "tab-1" },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(result?.content).toEqual([
      {
        type: "text",
        text: "Screenshot 800x600 CSS px; image 1000x750 px; devicePixelRatio 1.25 saved to C:/tmp/shot.png. CDP input coordinates use CSS px.",
      },
      { type: "image", data: "abc", mimeType: "image/png" },
    ]);
    expect(mocks.engageAgentBrowser).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", tabId: "tab-1" },
      "session-1",
    );
    expect(result?.details).toEqual({
      path: "C:/tmp/shot.png",
      width: 800,
      height: 600,
      imageWidth: 1000,
      imageHeight: 750,
      deviceScaleFactor: 1.25,
    });
  });

  it("returns accessibility snapshots as text", async () => {
    mocks.takeBrowserSnapshot.mockResolvedValueOnce({
      text: 'Page URL: https://example.test\nPage title: Example\n\n- button "Save" [ref=e1]',
      refCount: 1,
      truncated: false,
    });
    const tool = loadTool("browser_snapshot");

    const result = await tool.execute?.(
      "call-1",
      { viewId: "tab-1", maxLines: 200 },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(mocks.takeBrowserSnapshot).toHaveBeenCalledWith({
      target: { workspaceId: "workspace-1", tabId: "tab-1" },
      maxLines: 200,
    });
    expect(mocks.engageAgentBrowser).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", tabId: "tab-1" },
      "session-1",
    );
    expect(result?.content).toEqual([
      {
        type: "text",
        text: 'Snapshot (1 refs)\n\nPage URL: https://example.test\nPage title: Example\n\n- button "Save" [ref=e1]',
      },
    ]);
  });

  it("passes the workspace when closing a tab", async () => {
    const tool = loadTool("browser_tabs");

    await tool.execute?.(
      "call-1",
      { action: "close", viewId: "tab-1" },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(mocks.closeBrowserTab).toHaveBeenCalledWith("tab-1", "workspace-1");
  });

  it("passes the workspace when selecting a tab", async () => {
    mocks.selectBrowserTab.mockReturnValueOnce({ id: "tab-1", url: "https://example.test" });
    const tool = loadTool("browser_tabs");

    await tool.execute?.(
      "call-1",
      { action: "select", viewId: "tab-1" },
      undefined,
      undefined,
      toolCtx(),
    );

    expect(mocks.selectBrowserTab).toHaveBeenCalledWith(undefined, "tab-1", "workspace-1");
  });

  it("propagates a cross-workspace close error", async () => {
    mocks.closeBrowserTab.mockImplementationOnce(() => {
      throw new Error("Browser tab does not belong to this workspace.");
    });
    const tool = loadTool("browser_tabs");

    await expect(
      tool.execute?.(
        "call-1",
        { action: "close", viewId: "tab-1" },
        undefined,
        undefined,
        toolCtx(),
      ),
    ).rejects.toThrow("does not belong to this workspace");
    expect(mocks.selectBrowserTab).not.toHaveBeenCalled();
  });
});

describe("browser_cdp fail-closed policy", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) {
      mock.mockReset();
    }
    mocks.sendBrowserCdp.mockImplementation(
      async (_target: unknown, method: string, params: Record<string, unknown> = {}) => {
        assertCdpTransportCommandAllowed(method, params, CDP_METHOD_CATALOG_AUDITED_CHROMIUM);
        return {};
      },
    );
  });

  function cdpTool() {
    return loadTool("browser_cdp");
  }

  async function executeCdp(method: string, params: Record<string, unknown> = {}) {
    const tool = cdpTool();
    return tool.execute?.("call-1", { method, params }, undefined, undefined, toolCtx());
  }

  it.each([
    "Network.getAllCookies",
    "Network.getCookies",
    "Network.setCookie",
    "Network.setCookies",
    "Network.clearBrowserCookies",
    "Target.createTarget",
    "Target.attachToTarget",
    "Target.activateTarget",
    "Browser.close",
    "Browser.getVersion",
    "Storage.getCookies",
    "Debugger.enable",
    "Debugger.evaluateOnCallFrame",
    "Fetch.enable",
    "WebAuthn.enable",
    "IO.read",
    "Security.setIgnoreCertificateErrors",
    "Foo.unknown",
    "unknown",
  ])("passes sensitive or unknown method %s only to the transport boundary", async (method) => {
    await expect(executeCdp(method)).rejects.toThrow(/not allowed|malformed/);
    expect(mocks.sendBrowserCdp).toHaveBeenCalled();
    expect(mocks.engageAgentBrowser).toHaveBeenCalled();
  });

  it.each([
    "file:///etc/passwd",
    "file:///C:/Windows/System32/config/sam",
    "javascript:alert(document.cookie)",
    "data:text/html,<script>alert(1)</script>",
    "chrome://settings",
    "devtools://anything",
    "view-source:https://example.com",
    "vbscript:msgbox(1)",
  ])("rejects Page.navigate to %s", async (url) => {
    await expect(executeCdp("Page.navigate", { url })).rejects.toThrow("not allowed");
    expect(mocks.sendBrowserCdp).toHaveBeenCalled();
  });

  it.each([
    "https://example.com",
    "http://localhost:3000/app",
    "about:blank",
  ])("allows Page.navigate to %s", async (url) => {
    mocks.sendBrowserCdp.mockResolvedValueOnce({ frameId: "f" });
    await executeCdp("Page.navigate", { url });
    expect(mocks.sendBrowserCdp).toHaveBeenCalledWith(
      expect.anything(),
      "Page.navigate",
      { url },
      undefined,
      undefined,
      "session-1",
    );
  });

  it.each([
    "Runtime.evaluate",
    "Input.dispatchMouseEvent",
    "Input.insertText",
    "DOM.getDocument",
    "DOM.querySelector",
    "DOMSnapshot.captureSnapshot",
    "Accessibility.getFullAXTree",
    "Network.enable",
    "Page.captureScreenshot",
    "Emulation.setDeviceMetricsOverride",
  ])("allows automation method %s", async (method) => {
    mocks.sendBrowserCdp.mockResolvedValueOnce({});
    await executeCdp(method);
    expect(mocks.sendBrowserCdp).toHaveBeenCalledWith(
      expect.anything(),
      method,
      {},
      undefined,
      undefined,
      "session-1",
    );
  });
});

describe("browser tool read/write classification boundary", () => {
  function classify(toolName: string, input: Record<string, unknown>) {
    registerBrowserTools();
    return toolRegistry.classify({ toolName, input } as never);
  }

  it.each([
    "DOM.getDocument",
    "DOM.querySelector",
    "DOMSnapshot.captureSnapshot",
    "Accessibility.getFullAXTree",
    "Page.captureScreenshot",
  ])("classifies read-only %s as non-dangerous", (method) => {
    expect(classify("browser_cdp", { method }).dangerous).toBe(false);
  });

  it.each([
    "Runtime.evaluate",
    "Page.navigate",
    "Input.dispatchMouseEvent",
    "Input.insertText",
    "Emulation.setDeviceMetricsOverride",
    "DOM.setAttributeValue",
    "Network.setExtraHTTPHeaders",
  ])("classifies mutating %s as dangerous", (method) => {
    expect(classify("browser_cdp", { method }).dangerous).toBe(true);
  });

  it.each([
    "Network.getResponseBody",
    "Network.getCookies",
    "DOM.getPrematurelyPersistedData",
  ])("fails closed for uncatalogued %s even when the verb looks read-only", (method) => {
    expect(classify("browser_cdp", { method }).dangerous).toBe(true);
  });

  it("classifies screenshots/snapshots/events as non-mutating reads", () => {
    expect(classify("browser_screenshot", {}).dangerous).toBe(false);
    expect(classify("browser_snapshot", {}).dangerous).toBe(false);
    expect(classify("browser_events", {}).dangerous).toBe(false);
  });
});
