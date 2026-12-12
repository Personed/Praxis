import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeBrowserTab,
  drainBrowserEvents,
  engageAgentBrowser,
  navigateBrowser,
  releaseAgentBrowserControl,
  selectBrowserTab,
  sendBrowserCdp,
  setHiddenViewFrameMarker,
  waitForBrowserTabFirstLoadPaint,
} from "./browser-service";

const { closeTab, emitBrowserEvent, resolveTab, tabsForWorkspace, selectTab, loadUrlBounded } =
  vi.hoisted(() => ({
    closeTab: vi.fn(),
    emitBrowserEvent: vi.fn(),
    resolveTab: vi.fn(),
    tabsForWorkspace: vi.fn(),
    selectTab: vi.fn(),
    loadUrlBounded: vi.fn(),
  }));

vi.mock("./tab-store", () => ({
  closeTab,
  emitBrowserEvent,
  resolveTab,
  tabsForWorkspace,
  selectTab,
}));

vi.mock("./cdp/lifecycle", () => ({ loadUrlBounded }));

import { CDP_METHOD_CATALOG_AUDITED_CHROMIUM } from "./cdp/cdp-method-catalog";
import { assertCdpTransportCommandAllowed } from "./cdp/cdp-policy";
import redactionFixture from "./cdp/fixtures/cdp-event-redaction.json";
import { CdpSession } from "./cdp/session";

const referencePolicyDecider = async ({
  method,
  params,
  protocol,
}: {
  method: string;
  params: Record<string, unknown>;
  protocol: { chromiumVersion: string };
}) => {
  try {
    assertCdpTransportCommandAllowed(method, params, protocol.chromiumVersion);
    return { allowed: true, reason: "within-page-automation-contract", readOnly: true };
  } catch (error) {
    return {
      allowed: false,
      reason:
        error instanceof Error && "reason" in error && typeof error.reason === "string"
          ? error.reason
          : "admission-denied",
      readOnly: false,
    };
  }
};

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

function makeTab(id: string, workspaceId = "workspace-1") {
  return {
    workspaceId,
    info: { id },
    agentControlOwners: new Set<string>(),
    visual: { engage: vi.fn(), release: vi.fn() },
  };
}

describe("browser agent-control ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectTab.mockImplementation((_window: unknown, tabId: string) => ({ id: tabId }));
  });

  it("keeps a tab engaged until its last session owner releases", () => {
    const tab = makeTab("tab-1");
    resolveTab.mockReturnValue(tab);
    tabsForWorkspace.mockReturnValue([tab]);

    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    engageAgentBrowser({ tabId: "tab-1" }, "session-b");
    releaseAgentBrowserControl("workspace-1", "session-a");

    expect(tab.visual.engage).toHaveBeenCalledTimes(2);
    expect(tab.visual.release).not.toHaveBeenCalled();

    releaseAgentBrowserControl("workspace-1", "session-b");
    expect(tab.visual.release).toHaveBeenCalledTimes(1);
  });

  it("releases owners on separate tabs independently", () => {
    const first = makeTab("tab-1");
    const second = makeTab("tab-2");
    resolveTab.mockReturnValueOnce(first).mockReturnValueOnce(second);
    tabsForWorkspace.mockReturnValue([first, second]);

    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    engageAgentBrowser({ tabId: "tab-2" }, "session-b");
    releaseAgentBrowserControl("workspace-1", "session-a");

    expect(first.visual.release).toHaveBeenCalledTimes(1);
    expect(second.visual.release).not.toHaveBeenCalled();
  });

  it("handles releasing two owners of one tab in either order", () => {
    const tab = makeTab("tab-1");
    resolveTab.mockReturnValue(tab);
    tabsForWorkspace.mockReturnValue([tab]);

    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    engageAgentBrowser({ tabId: "tab-1" }, "session-b");
    releaseAgentBrowserControl("workspace-1", "session-b");
    expect(tab.visual.release).not.toHaveBeenCalled();
    releaseAgentBrowserControl("workspace-1", "session-a");

    expect(tab.visual.release).toHaveBeenCalledTimes(1);
  });

  it("does not duplicate the same session owner", () => {
    const tab = makeTab("tab-1");
    resolveTab.mockReturnValue(tab);
    tabsForWorkspace.mockReturnValue([tab]);

    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    releaseAgentBrowserControl("workspace-1", "session-a");

    expect(tab.visual.engage).toHaveBeenCalledTimes(1);
    expect(tab.visual.release).toHaveBeenCalledTimes(1);
  });

  it("ignores ownership after a tab is closed", () => {
    const tab = makeTab("tab-1");
    resolveTab.mockReturnValue(tab);
    engageAgentBrowser({ tabId: "tab-1" }, "session-a");
    // Closing removes the tab from the workspace's live tab collection.
    tabsForWorkspace.mockReturnValue([]);

    releaseAgentBrowserControl("workspace-1", "session-a");

    expect(tab.visual.release).not.toHaveBeenCalled();
  });

  it("rejects an agent-initiated navigation without its session owner", async () => {
    await expect(
      navigateBrowser({
        workspaceId: "workspace-1",
        url: "https://example.test",
        agentInitiated: true,
      }),
    ).rejects.toThrow("agentSessionId is required");
  });

  it("rejects cross-workspace engagement and navigation before selecting or leasing the tab", async () => {
    const tab = makeTab("tab-b", "workspace-2");
    resolveTab.mockImplementation(({ tabId, workspaceId }) => {
      if (tabId !== tab.info.id) throw new Error("Browser tab not found");
      if (workspaceId && workspaceId !== tab.workspaceId) {
        throw new Error("Browser tab does not belong to this workspace.");
      }
      return tab;
    });

    engageAgentBrowser({ tabId: "tab-b", workspaceId: "workspace-1" }, "session-a");
    await expect(
      navigateBrowser({
        workspaceId: "workspace-1",
        tabId: "tab-b",
        url: "https://example.test",
        agentInitiated: true,
        agentSessionId: "session-a",
      }),
    ).rejects.toThrow("does not belong to this workspace");
    await expect(
      navigateBrowser({
        workspaceId: "workspace-1",
        tabId: "tab-b",
        newTab: true,
        url: "https://example.test",
      }),
    ).rejects.toThrow("does not belong to this workspace");

    expect(selectTab).not.toHaveBeenCalled();
    expect(loadUrlBounded).not.toHaveBeenCalled();
    expect(tab.agentControlOwners).toEqual(new Set());
    expect(tab.visual.engage).not.toHaveBeenCalled();
  });

  it("rejects cross-workspace close before closing the tab", () => {
    resolveTab.mockImplementation(({ workspaceId }) => {
      if (workspaceId === "workspace-1") {
        throw new Error("Browser tab does not belong to this workspace.");
      }
    });

    expect(() => closeBrowserTab("tab-2", "workspace-1")).toThrow(
      "does not belong to this workspace",
    );

    expect(resolveTab).toHaveBeenCalledWith({ tabId: "tab-2", workspaceId: "workspace-1" });
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("rejects cross-workspace select before selecting the tab", () => {
    resolveTab.mockImplementation(({ workspaceId }) => {
      if (workspaceId === "workspace-1") {
        throw new Error("Browser tab does not belong to this workspace.");
      }
    });

    expect(() => selectBrowserTab(undefined, "tab-2", "workspace-1")).toThrow(
      "does not belong to this workspace",
    );

    expect(resolveTab).toHaveBeenCalledWith({ tabId: "tab-2", workspaceId: "workspace-1" });
    expect(selectTab).not.toHaveBeenCalled();
  });
});

describe("waitForBrowserTabFirstLoadPaint", () => {
  const measurementUrl = "about:blank#rev003-browser-surface-measurement";

  function makeLoadableTab(input: { loading?: boolean; url?: string; paint?: boolean }) {
    const listeners = new Map<string, Set<(...args: never[]) => void>>();
    const webContents = {
      isLoading: () => input.loading === true,
      getURL: () => input.url ?? measurementUrl,
      executeJavaScript: vi.fn(async () => input.paint !== false),
      once: (event: string, listener: (...args: never[]) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)?.add(listener);
      },
      on: (event: string, listener: (...args: never[]) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)?.add(listener);
      },
      removeListener: (event: string, listener: (...args: never[]) => void) => {
        listeners.get(event)?.delete(listener);
      },
      debugger: {
        isAttached: () => true,
        attach: () => {},
        detach: () => {},
        on: () => {},
        sendCommand: vi.fn(async () => ({})),
      },
    };
    const emit = (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) {
        (listener as (...a: unknown[]) => void)(...args);
      }
    };
    return {
      tab: {
        workspaceId: "workspace-1",
        info: { id: "tab-1" },
        view: { webContents },
        cdp: { ensureAttached: vi.fn(async () => {}) },
        agentControlOwners: new Set<string>(),
        visual: { engage: vi.fn(), release: vi.fn() },
      },
      emit,
      webContents,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves when the load is settled, the measurement URL committed and paint is observed", async () => {
    const { tab } = makeLoadableTab({});
    resolveTab.mockReturnValue(tab);

    await expect(
      waitForBrowserTabFirstLoadPaint("tab-1", { expectedUrl: measurementUrl }),
    ).resolves.toBeUndefined();
  });

  it("waits for a pending first load before checking the commit", async () => {
    const { tab, emit } = makeLoadableTab({ loading: true });
    resolveTab.mockReturnValue(tab);

    const pending = waitForBrowserTabFirstLoadPaint("tab-1", {
      expectedUrl: measurementUrl,
    });
    // Let the barrier register its listeners, then settle the load factually.
    await new Promise((resolve) => setTimeout(resolve, 10));
    tab.view.webContents.isLoading = () => false;
    emit("did-finish-load");
    await expect(pending).resolves.toBeUndefined();
  });

  it("rejects when the first load fails — the fixture navigation race aborting the measurement load", async () => {
    const { tab, emit } = makeLoadableTab({ loading: true });
    resolveTab.mockReturnValue(tab);

    const pending = waitForBrowserTabFirstLoadPaint("tab-1", {
      expectedUrl: measurementUrl,
    });
    const assertion = expect(pending).rejects.toThrow(/first load failed/);
    await new Promise((resolve) => setTimeout(resolve, 10));
    emit("did-fail-load", {}, -3, "ERR_ABORTED");
    await assertion;
  });

  it("rejects when the committed document is not the measurement URL", async () => {
    const { tab } = makeLoadableTab({ url: "about:blank" });
    resolveTab.mockReturnValue(tab);

    await expect(
      waitForBrowserTabFirstLoadPaint("tab-1", { expectedUrl: measurementUrl }),
    ).rejects.toThrow(/did not commit the expected measurement document/);
  });

  it("rejects when no document ever committed", async () => {
    const { tab } = makeLoadableTab({ url: "" });
    resolveTab.mockReturnValue(tab);

    await expect(waitForBrowserTabFirstLoadPaint("tab-1", {})).rejects.toThrow(
      /never committed any document/,
    );
  });

  it("rejects with a classified timeout when the surface never paints", async () => {
    const { tab, webContents } = makeLoadableTab({});
    webContents.executeJavaScript = vi.fn(() => new Promise(() => {})) as never;
    resolveTab.mockReturnValue(tab);

    await expect(waitForBrowserTabFirstLoadPaint("tab-1", { timeoutMs: 40 })).rejects.toThrow(
      /first paint was not observed/,
    );
  });
});

describe("setHiddenViewFrameMarker paint proof", () => {
  function makeMarkerTab(result: unknown) {
    const executeJavaScript = vi.fn(async () => result);
    return {
      workspaceId: "workspace-1",
      info: { id: "tab-1" },
      view: { webContents: { executeJavaScript } },
      agentControlOwners: new Set<string>(),
      visual: { engage: vi.fn(), release: vi.fn() },
      executeJavaScript,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requires paint-factual evidence: the evaluated script chains double-rAF after the mutation", async () => {
    const tab = makeMarkerTab(10);
    resolveTab.mockReturnValue(tab);

    await setHiddenViewFrameMarker("tab-1", 10);

    const script = (tab.executeJavaScript.mock.calls[0] as unknown as [string])[0];
    // executeJavaScript returning the value alone does not prove paint; the
    // script itself must chain requestAnimationFrame twice after the mutation.
    expect(script).toContain("setHiddenViewFrameMarker");
    expect((script.match(/requestAnimationFrame/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("rejects when the fixture does not confirm the requested marker", async () => {
    const tab = makeMarkerTab(999);
    resolveTab.mockReturnValue(tab);

    await expect(setHiddenViewFrameMarker("tab-1", 10)).rejects.toThrow(
      /did not confirm the requested frame marker/,
    );
  });

  it("rejects with a bounded timeout when the surface never paints", async () => {
    const tab = makeMarkerTab(10);
    tab.executeJavaScript = vi.fn(() => new Promise(() => {})) as never;
    tab.view.webContents.executeJavaScript = tab.executeJavaScript;
    resolveTab.mockReturnValue(tab);

    await expect(setHiddenViewFrameMarker("tab-1", 10, 40)).rejects.toThrow(
      /paint was not observed/,
    );
  });
});

describe("SEC-03 direct browser CDP boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("denies a direct sendBrowserCdp bypass before debugger.sendCommand", async () => {
    let attached = false;
    const sendCommand = vi.fn(async () => ({}));
    const debug = {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
      },
      on: vi.fn(),
      sendCommand,
      modusTargetContext: () => ({ targetId: "target-1", rootSessionId: "root-session" }),
      modusBrowserVersion: vi.fn(async () => CDP_METHOD_CATALOG_AUDITED_CHROMIUM),
    };
    const cdp = new CdpSession(
      { debugger: debug } as unknown as WebContents,
      referencePolicyDecider,
    );
    await cdp.attach();
    sendCommand.mockClear();
    resolveTab.mockReturnValue({ info: { id: "tab-1" }, cdp });

    await expect(
      sendBrowserCdp({ tabId: "tab-1" }, "Target.createTarget", {}, "forged-session"),
    ).rejects.toThrow(/not a child session|outside the per-page automation contract/);

    expect(sendCommand).not.toHaveBeenCalled();
    expect(cdp.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({
        decision: "deny",
        method: "Target.createTarget",
        tabId: "tab-1",
        toolName: "browser_cdp",
      }),
    ]);
  });
});

describe("SEC-03 redacted browser events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("browser_events sees only typed projections without synthetic secrets", async () => {
    const { webContents, emitMessage } = eventingWebContents();
    const cdp = new CdpSession(webContents);
    await cdp.attach();
    resolveTab.mockReturnValue({ info: { id: "tab-1" }, cdp });

    for (const event of redactionFixture.events) {
      emitMessage(event.method, event.params);
    }

    const drained = drainBrowserEvents({ tabId: "tab-1" });
    expect(drained).toHaveLength(2);
    const serialized = JSON.stringify(drained);
    for (const marker of redactionFixture.secretMarkers) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized).not.toContain("headers");
    expect(serialized).not.toContain("postData");
    expect(serialized).not.toContain("sessionId");
    expect(serialized).not.toContain("frameId");
    expect(serialized).not.toContain("requestId");
  });
});
