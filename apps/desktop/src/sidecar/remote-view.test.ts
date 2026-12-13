import { describe, expect, it } from "vitest";
import { RemoteWebContentsView } from "./remote-view";

type MutableNavContents = {
  navEntries: { url: string; title: string }[];
  navIndex: number;
};

function installHistoryHarness(view: RemoteWebContentsView, calls: string[]) {
  const contents = view.webContents as unknown as MutableNavContents;
  contents.navEntries = [
    { url: "http://127.0.0.1/first", title: "first" },
    { url: "http://127.0.0.1/second", title: "second" },
  ];
  contents.navIndex = 1;
  view.sessionId = "session-1";
  const entries = [
    { id: 11, url: "http://127.0.0.1/first" },
    { id: 22, url: "http://127.0.0.1/second" },
  ];
  let currentIndex = 1;
  Object.assign(view as unknown as { connRef: unknown }, {
    connRef: {
      isClosed: false,
      send: (method: string, params?: { entryId?: number }) => {
        calls.push(method);
        if (method === "Page.getNavigationHistory") {
          return Promise.resolve({ entries, currentIndex });
        }
        if (method === "Page.navigateToHistoryEntry") {
          currentIndex = entries.findIndex((entry) => entry.id === params?.entryId);
        }
        return Promise.resolve({});
      },
    },
  });
  return contents;
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe("RemoteWebContents navigation history", () => {
  it("preserves the forward entry across back and forward traversals", async () => {
    const view = new RemoteWebContentsView();
    const calls: string[] = [];
    const contents = installHistoryHarness(view, calls);
    const internals = view as unknown as {
      handleEvent(method: string, params: Record<string, unknown>): void;
    };

    view.webContents.navigationHistory.goBack();
    await flushMicrotasks();
    expect(view.webContents.navigationHistory.getActiveIndex()).toBe(0);
    expect(view.webContents.navigationHistory.canGoForward()).toBe(true);

    internals.handleEvent("Page.frameNavigated", {
      frame: { url: "http://127.0.0.1/first" },
    });
    expect(contents.navEntries).toHaveLength(2);
    expect(contents.navEntries[0]?.title).toBe("first");
    expect(view.webContents.navigationHistory.canGoForward()).toBe(true);

    view.webContents.navigationHistory.goForward();
    await flushMicrotasks();
    expect(calls.filter((method) => method === "Page.navigateToHistoryEntry")).toHaveLength(2);
    expect(view.webContents.navigationHistory.getActiveIndex()).toBe(1);

    internals.handleEvent("Page.frameNavigated", {
      frame: { url: "http://127.0.0.1/second" },
    });
    expect(contents.navEntries).toHaveLength(2);
    expect(view.webContents.navigationHistory.canGoForward()).toBe(false);
  });

  it("uses the positional CDP history entry when URLs repeat", async () => {
    const view = new RemoteWebContentsView();
    const contents = view.webContents as unknown as MutableNavContents;
    contents.navEntries = [
      { url: "http://127.0.0.1/repeated", title: "first" },
      { url: "http://127.0.0.1/repeated", title: "second" },
    ];
    contents.navIndex = 1;
    view.sessionId = "session-1";
    const navigations: number[] = [];
    Object.assign(view as unknown as { connRef: unknown }, {
      connRef: {
        isClosed: false,
        send: (method: string, params?: { entryId?: number }) => {
          if (method === "Page.getNavigationHistory") {
            return Promise.resolve({
              entries: [
                { id: 11, url: "http://127.0.0.1/repeated" },
                { id: 22, url: "http://127.0.0.1/repeated" },
              ],
              currentIndex: 1,
            });
          }
          if (method === "Page.navigateToHistoryEntry" && params?.entryId !== undefined) {
            navigations.push(params.entryId);
          }
          return Promise.resolve({});
        },
      },
    });

    view.webContents.navigationHistory.goBack();
    await flushMicrotasks();

    expect(navigations).toEqual([11]);
  });

  it("preserves forward entries for same-document history traversal", async () => {
    const view = new RemoteWebContentsView();
    installHistoryHarness(view, []);
    const contents = view.webContents as unknown as MutableNavContents;
    contents.navEntries = [
      { url: "http://127.0.0.1/page#first", title: "page" },
      { url: "http://127.0.0.1/page#second", title: "page" },
    ];
    contents.navIndex = 1;
    const internals = view as unknown as {
      handleEvent(method: string, params: Record<string, unknown>): void;
    };

    view.webContents.navigationHistory.goBack();
    await flushMicrotasks();
    internals.handleEvent("Page.navigatedWithinDocument", {
      url: "http://127.0.0.1/page#first",
    });

    expect(contents.navEntries).toHaveLength(2);
    expect(view.webContents.navigationHistory.getActiveIndex()).toBe(0);
    expect(view.webContents.navigationHistory.canGoForward()).toBe(true);
  });

  it("truncates forward entries for a new navigation", () => {
    const view = new RemoteWebContentsView();
    const contents = installHistoryHarness(view, []);
    const internals = view as unknown as {
      handleEvent(method: string, params: Record<string, unknown>): void;
    };
    contents.navIndex = 0;

    internals.handleEvent("Page.frameNavigated", {
      frame: { url: "http://127.0.0.1/third" },
    });

    expect(contents.navEntries).toEqual([
      { url: "http://127.0.0.1/first", title: "first" },
      { url: "http://127.0.0.1/third", title: "" },
    ]);
    expect(view.webContents.navigationHistory.canGoForward()).toBe(false);
  });
});

describe("RemoteWebContents executeJavaScript promise parity", () => {
  function installEvaluateHarness(
    view: RemoteWebContentsView,
    responder: (
      method: string,
      params: Record<string, unknown>,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>,
  ) {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    view.sessionId = "session-1";
    Object.assign(view as unknown as { connRef: unknown }, {
      connRef: {
        isClosed: false,
        send: (method: string, params: Record<string, unknown> = {}) => {
          calls.push({ method, params });
          return Promise.resolve(responder(method, params));
        },
      },
    });
    return calls;
  }

  it("passes exactly awaitPromise: true and returnByValue: true to Runtime.evaluate", async () => {
    const view = new RemoteWebContentsView();
    const calls = installEvaluateHarness(view, () => ({ result: { value: 1 } }));
    await view.webContents.executeJavaScript("1");
    const evaluate = calls.find((call) => call.method === "Runtime.evaluate");
    expect(evaluate?.params.awaitPromise).toBe(true);
    expect(evaluate?.params.returnByValue).toBe(true);
  });

  it("resolves an async evaluation promise with its eventual value", async () => {
    const view = new RemoteWebContentsView();
    // CDP with awaitPromise: the browser itself resolves the promise and the
    // response carries the eventual primitive — the shim must surface it.
    installEvaluateHarness(view, () => ({ result: { value: 42 } }));
    await expect(view.webContents.executeJavaScript("(async () => 42)()")).resolves.toBe(42);
  });

  it("resolves object values from async evaluation factually", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, () => ({ result: { value: { href: "https://x.test/" } } }));
    await expect(view.webContents.executeJavaScript("(async () => location)()")).resolves.toEqual({
      href: "https://x.test/",
    });
  });

  it("rejects factually when the async evaluation rejects", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, () => ({
      result: {},
      exceptionDetails: {
        text: "Uncaught (in promise)",
        exception: { description: "Error: fixture control missing" },
      },
    }));
    await expect(
      view.webContents.executeJavaScript("(async () => { throw new Error('x'); })()"),
    ).rejects.toThrow("fixture control missing");
  });

  it("returns synchronous values unchanged", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, () => ({ result: { value: "sync-value" } }));
    await expect(view.webContents.executeJavaScript("'sync-value'")).resolves.toBe("sync-value");
  });

  it("rejects factually on synchronous throws instead of swallowing them as undefined", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, () => ({
      exceptionDetails: {
        text: "Uncaught",
        exception: { description: "TypeError: Cannot read properties of null" },
      },
    }));
    await expect(view.webContents.executeJavaScript("null.x")).rejects.toThrow(
      "Cannot read properties of null",
    );
  });

  it("falls back to exceptionDetails text when no exception description exists", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, () => ({
      exceptionDetails: { text: "Uncaught SyntaxError: Unexpected token" },
    }));
    await expect(view.webContents.executeJavaScript("(((")).rejects.toThrow("SyntaxError");
  });

  it("applies the same awaitPromise parity in isolated worlds", async () => {
    const view = new RemoteWebContentsView();
    const calls = installEvaluateHarness(view, (method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      return { result: { value: "isolated-result" } };
    });
    await expect(
      view.webContents.executeJavaScriptInIsolatedWorld(3, "(async () => 'isolated-result')()"),
    ).resolves.toBe("isolated-result");
    const evaluate = calls.find((call) => call.method === "Runtime.evaluate");
    expect(evaluate?.params.awaitPromise).toBe(true);
    expect(evaluate?.params.returnByValue).toBe(true);
    expect(evaluate?.params.contextId).toBe(7);
  });

  it("rejects isolated-world evaluation failures factually", async () => {
    const view = new RemoteWebContentsView();
    installEvaluateHarness(view, (method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      return {
        exceptionDetails: {
          text: "Uncaught",
          exception: { description: "Error: overlay bootstrap failed" },
        },
      };
    });
    await expect(
      view.webContents.executeJavaScriptInIsolatedWorld(3, "throw new Error('x')"),
    ).rejects.toThrow("overlay bootstrap failed");
  });
});
