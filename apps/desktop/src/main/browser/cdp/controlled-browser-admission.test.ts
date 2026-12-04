/**
 * Explicit controlled-browser proof for SEC-03. It is opt-in because it spawns
 * a real Chromium executable; run with MODUS_RUN_CONTROLLED_BROWSER_TESTS=1.
 * For full fidelity, point MODUS_CHROMIUM_PATH at the pinned chrome-headless-shell.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CDP_METHOD_CATALOG,
  CDP_METHOD_CATALOG_AUDITED_CHROMIUM,
  cdpCatalogClassification,
} from "./cdp-method-catalog";
import { isCdpNavigationUrlAllowed } from "./cdp-policy";
import { CdpSession } from "./session";

const controlled =
  process.env.MODUS_RUN_CONTROLLED_BROWSER_TESTS === "1" ? describe : describe.skip;

type RpcInput = {
  method: string;
  params: Record<string, unknown>;
  target: { tabId?: string; targetId?: string; rootSessionId?: string };
  caller: { surface?: string };
  protocol: { chromiumVersion?: string };
};

function rustEquivalentDecision(input: RpcInput): {
  allowed: boolean;
  reason: string;
  readOnly: boolean;
} {
  const readOnly = cdpCatalogClassification(input.method)?.mutability === "read";
  const deny = (reason: string) => ({ allowed: false, reason, readOnly });
  if (input.caller.surface !== "agent") return deny("internal-caller-channel-unimplemented");
  if (!input.target.tabId || !input.target.targetId || !input.target.rootSessionId) {
    return deny("missing-target-context");
  }
  if (!input.params || typeof input.params !== "object" || Array.isArray(input.params)) {
    return deny("malformed-params");
  }
  if (input.protocol.chromiumVersion !== CDP_METHOD_CATALOG_AUDITED_CHROMIUM) {
    return deny("protocol-version-mismatch");
  }
  if (!input.method.includes(".") || input.method.split(".")[1] === "") {
    return deny("malformed-method");
  }
  if (!CDP_METHOD_CATALOG.has(input.method)) return deny("method-outside-exact-catalog");
  if (input.method === "Page.navigate") {
    const url = typeof input.params.url === "string" ? input.params.url : "";
    if (!url) return deny("missing-navigation-url");
    if (!isCdpNavigationUrlAllowed(url)) return deny("navigation-url-outside-browser-policy");
  }
  return { allowed: true, reason: "within-page-automation-contract", readOnly };
}

controlled("SEC-03 controlled-browser admission", () => {
  let configHome = "";
  let view: import("../../../sidecar/remote-view").RemoteWebContentsView;
  let chromium: typeof import("../../../sidecar/chromium").chromiumManager;
  let rpcServer: Server;
  const rpcInputs: RpcInput[] = [];

  function acceptRpc(socket: Socket): void {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const frame = JSON.parse(line) as {
          type: string;
          id: string;
          token: string;
          operation: string;
          params: RpcInput;
        };
        if (frame.type !== "invoke") continue;
        if (frame.token !== "controlled-secret" || frame.operation !== "cdp_policy.decide") {
          socket.write(
            `${JSON.stringify({ type: "error", id: frame.id, error: { message: "unauthorized", name: "Unauthorized" } })}\n`,
          );
          continue;
        }
        rpcInputs.push(frame.params);
        socket.write(
          `${JSON.stringify({ type: "result", id: frame.id, value: rustEquivalentDecision(frame.params) })}\n`,
        );
      }
    });
  }

  beforeAll(async () => {
    rpcServer = createServer(acceptRpc);
    await new Promise<void>((resolve, reject) => {
      rpcServer.once("error", reject);
      rpcServer.listen(0, "127.0.0.1", () => resolve());
    });
    const address = rpcServer.address();
    if (!address || typeof address === "string") throw new Error("RPC test server did not bind");
    process.env.MODUS_CDP_POLICY_REVERSE_PORT = String(address.port);
    process.env.MODUS_CDP_POLICY_REVERSE_TOKEN = "controlled-secret";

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
    await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
    if (configHome) rmSync(configHome, { recursive: true, force: true });
  });

  it("uses the production reverse-RPC decision path and blocks critical methods before WebContents", async () => {
    const session = new CdpSession(view.webContents as unknown as WebContents);
    await session.attach();
    const sendSpy = vi.spyOn(view.webContents.debugger, "sendCommand");
    sendSpy.mockClear();
    rpcInputs.length = 0;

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
    expect(rpcInputs).toHaveLength(5);
    expect(rpcInputs[0]).toEqual(
      expect.objectContaining({
        method: "Target.createTarget",
        target: expect.objectContaining({
          tabId: "controlled-tab",
          targetId: view.targetId,
          rootSessionId: view.sessionId,
        }),
        caller: expect.objectContaining({ surface: "agent", toolName: "browser_cdp" }),
        protocol: { chromiumVersion: CDP_METHOD_CATALOG_AUDITED_CHROMIUM },
      }),
    );

    const result = await session.sendAgent<{ root?: unknown }>("DOM.getDocument", {}, undefined, {
      tabId: "controlled-tab",
      toolName: "browser_cdp",
    });
    expect(result.root).toBeDefined();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith("DOM.getDocument", {}, undefined);
  }, 30_000);
});
