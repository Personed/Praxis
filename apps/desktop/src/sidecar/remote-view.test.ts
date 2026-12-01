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
