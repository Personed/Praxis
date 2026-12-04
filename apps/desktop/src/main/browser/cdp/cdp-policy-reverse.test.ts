import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captured: vi.fn<() => { port: string | undefined; token: string | undefined }>(() => ({
    port: "12345",
    token: "secret",
  })),
  invoke: vi.fn(),
  close: vi.fn(),
  endpoints: [] as unknown[],
}));

vi.mock("../../../sidecar/electron-shim", () => ({
  capturedCdpPolicyReverseEnv: mocks.captured,
}));

vi.mock("../../../sidecar/reverse-rpc", () => ({
  ReverseRpcClient: class {
    constructor(endpoint: unknown) {
      mocks.endpoints.push(endpoint);
    }
    invoke = mocks.invoke;
    close = mocks.close;
  },
}));

import { closeCdpPolicyReverseClient, decideCdpInputWithRust } from "./cdp-policy-reverse";

describe("CDP policy reverse-RPC client", () => {
  beforeEach(() => {
    closeCdpPolicyReverseClient();
    mocks.invoke.mockReset();
    mocks.close.mockClear();
    mocks.endpoints.length = 0;
    mocks.captured.mockReturnValue({ port: "12345", token: "secret" });
  });

  it("invokes the Rust decision operation with the complete camelCase input", async () => {
    mocks.invoke.mockResolvedValue({
      allowed: false,
      reason: "method-outside-exact-catalog",
      readOnly: false,
    });
    const input = {
      method: "Network.getAllCookies",
      params: {},
      target: {
        tabId: "tab-1",
        targetId: "target-1",
        sessionId: "child-session",
        rootSessionId: "root-session",
        frameId: "frame-1",
      },
      caller: { surface: "agent" as const, toolName: "browser_cdp", agentSessionId: "agent-1" },
      protocol: { chromiumVersion: "158.0.8127.107" },
    };

    await expect(decideCdpInputWithRust(input)).resolves.toEqual({
      allowed: false,
      reason: "method-outside-exact-catalog",
      readOnly: false,
    });
    expect(mocks.endpoints).toEqual([{ port: 12345, token: "secret" }]);
    expect(mocks.invoke).toHaveBeenCalledWith("cdp_policy.decide", input, undefined);
  });

  it("fails closed on malformed decisions and missing bridge configuration", async () => {
    mocks.invoke.mockResolvedValue({ allowed: true, reason: "", readOnly: true });
    await expect(
      decideCdpInputWithRust({
        method: "DOM.getDocument",
        params: {},
        target: { tabId: "tab", targetId: "target", rootSessionId: "root" },
        caller: { surface: "agent" },
        protocol: { chromiumVersion: "158.0.8127.107" },
      }),
    ).rejects.toThrow(/malformed decision/);

    closeCdpPolicyReverseClient();
    mocks.captured.mockReturnValue({ port: undefined, token: undefined });
    await expect(
      decideCdpInputWithRust({
        method: "DOM.getDocument",
        params: {},
        target: { tabId: "tab", targetId: "target", rootSessionId: "root" },
        caller: { surface: "agent" },
        protocol: { chromiumVersion: "158.0.8127.107" },
      }),
    ).rejects.toThrow(/not configured/);
  });
});
