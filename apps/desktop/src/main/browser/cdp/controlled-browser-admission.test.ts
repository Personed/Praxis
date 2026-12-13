/**
 * Explicit controlled-browser proof for SEC-03. It is opt-in because it spawns
 * a real Chromium executable; run with MODUS_RUN_CONTROLLED_BROWSER_TESTS=1.
 * CI points MODUS_CHROMIUM_PATH at the pinned chrome-headless-shell and
 * MODUS_CDP_POLICY_REVERSE_BIN at the production Rust reverse-RPC harness.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CdpSession } from "./session";

const controlled =
  process.env.MODUS_RUN_CONTROLLED_BROWSER_TESTS === "1" ? describe : describe.skip;

function defaultHarnessBinary(): string {
  return join(process.cwd(), "target", "debug", "cdp-policy-reverse-server");
}

async function startRustPolicyHarness(child: ChildProcess): Promise<number> {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const started = Date.now();
  while (!stdout.includes("\n")) {
    if (Date.now() - started > 10_000) {
      throw new Error(`Rust CDP policy harness did not report its port. stderr=${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const port = Number(stdout.split(/\r?\n/, 1)[0]);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Rust CDP policy harness reported invalid port: ${stdout}`);
  }
  return port;
}

controlled("SEC-03 controlled-browser admission", () => {
  let configHome = "";
  let view: import("../../../sidecar/remote-view").RemoteWebContentsView;
  let chromium: typeof import("../../../sidecar/chromium").chromiumManager;
  let rustHarness: ChildProcess;
  let localHttp: HttpServer;
  let localUrl = "";

  beforeAll(async () => {
    const token = randomUUID();
    rustHarness = spawn(process.env.MODUS_CDP_POLICY_REVERSE_BIN ?? defaultHarnessBinary(), [], {
      env: { MODUS_CDP_POLICY_HARNESS_TOKEN: token },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const port = await startRustPolicyHarness(rustHarness);
    process.env.MODUS_CDP_POLICY_REVERSE_PORT = String(port);
    process.env.MODUS_CDP_POLICY_REVERSE_TOKEN = token;

    localHttp = createHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<title>sec03 local fixture</title><main>local navigation fixture</main>");
    });
    await new Promise<void>((resolve, reject) => {
      localHttp.once("error", reject);
      localHttp.listen(0, "127.0.0.1", () => resolve());
    });
    const address = localHttp.address();
    if (!address || typeof address === "string") throw new Error("local fixture did not bind");
    localUrl = `http://127.0.0.1:${address.port}/`;

    configHome = mkdtempSync(join(tmpdir(), "modus-sec03-browser-"));
    process.env.XDG_CONFIG_HOME = configHome;
    vi.resetModules();
    const [{ RemoteWebContentsView }, chromiumModule] = await Promise.all([
      import("../../../sidecar/remote-view"),
      import("../../../sidecar/chromium"),
    ]);
    chromium = chromiumModule.chromiumManager;
    view = new RemoteWebContentsView({
      webPreferences: { partition: "persist:sec03-controlled-test" },
    });
    await view.ensureAttached();
  }, 45_000);

  afterAll(async () => {
    const { closeCdpPolicyReverseClient } = await import("./cdp-policy-reverse");
    closeCdpPolicyReverseClient();
    if (view?.targetId) await chromium.closeTarget(view.targetId);
    chromium?.dispose();
    rustHarness?.kill();
    await new Promise<void>((resolve) => localHttp.close(() => resolve()));
    if (configHome) rmSync(configHome, { recursive: true, force: true });
  });

  it("uses the Rust production decision path and blocks critical methods before WebContents", async () => {
    const session = new CdpSession(view.webContents as unknown as WebContents);
    await session.attach();
    const sendSpy = vi.spyOn(view.webContents.debugger, "sendCommand");
    sendSpy.mockClear();

    for (const method of [
      "Target.createTarget",
      "Network.getAllCookies",
      "DOM.setFileInputFiles",
      "Page.addScriptToEvaluateOnNewDocument",
      "Page.setDownloadBehavior",
    ]) {
      await expect(
        session.sendAgent(method, {}, undefined, {
          tabId: "controlled-tab",
          toolName: "browser_cdp",
        }),
      ).rejects.toThrow(/method-outside-exact-catalog/);
    }
    expect(sendSpy).not.toHaveBeenCalled();

    for (const url of ["file:///etc/passwd", "javascript:alert(1)"]) {
      await expect(
        session.sendAgent("Page.navigate", { url }, undefined, {
          tabId: "controlled-tab",
          toolName: "browser_cdp",
        }),
      ).rejects.toThrow(/navigation-url-outside-browser-policy/);
    }
    expect(sendSpy).not.toHaveBeenCalled();

    const result = await session.sendAgent<{ root?: unknown }>("DOM.getDocument", {}, undefined, {
      tabId: "controlled-tab",
      toolName: "browser_cdp",
    });
    expect(result.root).toBeDefined();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith("DOM.getDocument", {}, undefined);
  }, 30_000);

  it("preserves legitimate loopback navigation and emits only redacted event projections", async () => {
    const session = new CdpSession(view.webContents as unknown as WebContents);
    await session.attach();
    session.drainEvents();

    await session.sendAgent("Page.navigate", { url: localUrl }, undefined, {
      tabId: "controlled-tab",
      toolName: "browser_cdp",
    });
    await vi.waitFor(async () => {
      const location = await session.sendAgent<{ result?: { value?: string } }>(
        "Runtime.evaluate",
        { expression: "location.href", returnByValue: true },
        undefined,
        { tabId: "controlled-tab", toolName: "browser_cdp" },
      );
      expect(location.result?.value).toBe(localUrl);
    });

    const events = session.drainEvents();
    expect(events.some((event) => event.kind === "navigation")).toBe(true);
    expect(events.some((event) => event.url === localUrl)).toBe(true);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toMatch(/authorization|cookie|postData|sessionId|frameId/i);
    expect(
      events.every((event) => typeof event.method === "string" && typeof event.kind === "string"),
    ).toBe(true);
  }, 30_000);

  it("proves parser canonicalization matches Chromium effective navigation", async () => {
    const session = new CdpSession(view.webContents as unknown as WebContents);
    await session.attach();
    const sendSpy = vi.spyOn(view.webContents.debugger, "sendCommand");
    sendSpy.mockClear();

    const base = new URL(localUrl);
    const port = base.port;
    const cases = [
      {
        name: "scheme case and dot segments",
        raw: `HTTP://127.0.0.1:${port}//a/../b?x=%61#frag`,
      },
      {
        name: "shorthand IPv4 host",
        raw: `http://127.1:${port}/a/./b/../c?x=1#shorthand`,
      },
      {
        name: "hex IPv4 host",
        raw: `http://0x7f.0.0.1:${port}/%7e%41//d?hex=1`,
      },
      {
        name: "space and unicode path bytes",
        raw: `http://127.0.0.1:${port}/a b/é?x=1#unicode`,
      },
    ];

    for (const testCase of cases) {
      const parserCanonicalUrl = new URL(testCase.raw).href;
      // Non-vacuous negative control: every input is non-canonical as received,
      // so equality between parserCanonicalUrl and Chromium's observed URL is a
      // real parser-versus-browser comparison. The final dispatch assertion
      // pins that the admitted input bytes are also the bytes sent to CDP.
      expect(parserCanonicalUrl, testCase.name).not.toBe(testCase.raw);

      await session.sendAgent("Page.navigate", { url: testCase.raw }, undefined, {
        tabId: "controlled-tab",
        toolName: "browser_cdp",
      });

      let observedUrl = "";
      await vi.waitFor(async () => {
        const location = await session.sendAgent<{ result?: { value?: string } }>(
          "Runtime.evaluate",
          { expression: "location.href", returnByValue: true },
          undefined,
          { tabId: "controlled-tab", toolName: "browser_cdp" },
        );
        observedUrl = location.result?.value ?? "";
        expect(observedUrl, testCase.name).toBe(parserCanonicalUrl);
      });

      const navigateCalls = sendSpy.mock.calls.filter(([method]) => method === "Page.navigate");
      const navigateParams = navigateCalls.at(-1)?.[1] as { url?: unknown } | undefined;
      expect(navigateParams?.url, testCase.name).toBe(testCase.raw);
      expect(observedUrl, testCase.name).toBe(parserCanonicalUrl);
    }
  }, 45_000);

  it("resolves executeJavaScript with Electron promise parity in the real browser", async () => {
    // Dynamic protocol regression against real Chromium — CDP-param mocks
    // alone cannot prove the browser honors awaitPromise as the shim expects.
    await expect(view.webContents.executeJavaScript("40 + 2")).resolves.toBe(42);
    await expect(view.webContents.executeJavaScript("(async () => 42)()")).resolves.toBe(42);
    await expect(
      view.webContents.executeJavaScript(
        "(async () => new Promise((resolve) => setTimeout(() => resolve('deferred'), 20)))()",
      ),
    ).resolves.toBe("deferred");
    const objectResult = await view.webContents.executeJavaScript(
      "(async () => ({ href: location.href, ready: document.readyState }))()",
    );
    expect(objectResult).toMatchObject({ href: expect.stringContaining("127.0.0.1") });
    await expect(
      view.webContents.executeJavaScript(
        "(async () => { throw new Error('controlled async rejection'); })()",
      ),
    ).rejects.toThrow(/controlled async rejection/);
    await expect(view.webContents.executeJavaScript("null.x")).rejects.toThrow(
      /Cannot read propert/,
    );
  }, 30_000);

  it("resolves isolated-world evaluation with the same parity in the real browser", async () => {
    await expect(
      view.webContents.executeJavaScriptInIsolatedWorld(977, [
        { code: "(async () => 'isolated-async-ok')()" },
      ]),
    ).resolves.toBe("isolated-async-ok");
    await expect(
      view.webContents.executeJavaScriptInIsolatedWorld(977, [{ code: "'isolated-sync'" }]),
    ).resolves.toBe("isolated-sync");
    await expect(
      view.webContents.executeJavaScriptInIsolatedWorld(977, [
        { code: "throw new Error('isolated sync rejection')" },
      ]),
    ).rejects.toThrow(/isolated sync rejection/);
  }, 30_000);
});
