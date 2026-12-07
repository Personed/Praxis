import type { WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CDP_METHOD_CATALOG_AUDITED_CHROMIUM } from "./cdp-method-catalog";
import { assertCdpTransportCommandAllowed } from "./cdp-policy";
import redactionFixture from "./fixtures/cdp-event-redaction.json";
import { type CdpAdmissionDecider, CdpSession } from "./session";

/** Minimal WebContents whose debugger never answers a command, to prove that
 *  `send` can no longer hang waiting for a lost CDP response. */
function neverAnsweringWebContents(): WebContents {
  const dbg = {
    isAttached: () => true,
    attach: () => undefined,
    detach: () => undefined,
    on: () => undefined,
    sendCommand: () => new Promise(() => {}),
  };
  return { debugger: dbg } as unknown as WebContents;
}

function eventingWebContents(): {
  webContents: WebContents;
  emitMessage: (method: string, params?: Record<string, unknown>, sessionId?: string) => void;
} {
  let attached = false;
  const listeners: Array<
    (event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) => void
  > = [];
  const dbg = {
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
    webContents: { debugger: dbg } as unknown as WebContents,
    emitMessage: (method, params = {}, sessionId) => {
      for (const listener of listeners) {
        listener({}, method, params, sessionId);
      }
    },
  };
}

function transportBackedWebContents(chromiumVersion = CDP_METHOD_CATALOG_AUDITED_CHROMIUM): {
  webContents: WebContents;
  sendCommand: ReturnType<typeof vi.fn>;
  emitMessage: (method: string, params?: Record<string, unknown>, sessionId?: string) => void;
} {
  let attached = false;
  const listeners: Array<
    (event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) => void
  > = [];
  const sendCommand = vi.fn(async () => ({}));
  const dbg = {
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
    sendCommand,
    modusTargetContext: () => ({ targetId: "target-1", rootSessionId: "root-session" }),
    modusBrowserVersion: vi.fn(async () => chromiumVersion),
  };
  return {
    webContents: { debugger: dbg } as unknown as WebContents,
    sendCommand,
    emitMessage: (method, params = {}, sessionId) => {
      for (const listener of listeners) {
        listener({}, method, params, sessionId);
      }
    },
  };
}

function referencePolicyDecider(): CdpAdmissionDecider {
  return async ({ method, params, protocol }) => {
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
}

function policyBackedSession(webContents: WebContents): CdpSession {
  return new CdpSession(webContents, referencePolicyDecider());
}

describe("CdpSession.send bounding", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects a command whose response never arrives instead of hanging forever", async () => {
    vi.useFakeTimers();
    const session = policyBackedSession(neverAnsweringWebContents());

    const pending = session.sendInternal("Input.dispatchKeyEvent");
    const assertion = expect(pending).rejects.toThrow(/timed out/i);
    // Past the default 25s bound; without the timeout race this never settles.
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it("rejects immediately when handed an already-aborted signal", async () => {
    const session = policyBackedSession(neverAnsweringWebContents());
    await expect(
      session.sendInternal("Page.captureScreenshot", {}, undefined, AbortSignal.abort()),
    ).rejects.toThrow(/abort/i);
  });

  it("rejects an in-flight command when its abort signal fires (Stop)", async () => {
    const session = policyBackedSession(neverAnsweringWebContents());
    const controller = new AbortController();

    const pending = session.sendInternal("Page.navigate", {}, undefined, controller.signal);
    controller.abort();

    await expect(pending).rejects.toThrow(/abort/i);
  });

  it("drains typed redacted CDP events exactly once", async () => {
    const { webContents, emitMessage } = eventingWebContents();
    const session = policyBackedSession(webContents);

    await session.attach();
    emitMessage("Network.requestWillBeSent", {
      type: "Document",
      request: { url: "https://example.com/path?token=secret", method: "GET" },
    });
    emitMessage("Page.loadEventFired", {}, "child-session");

    expect(session.drainEvents()).toEqual([
      expect.objectContaining({
        method: "Network.requestWillBeSent",
        kind: "network",
        url: "https://example.com/path",
        requestMethod: "GET",
      }),
      expect.objectContaining({
        method: "Page.loadEventFired",
        kind: "navigation",
      }),
    ]);
    expect(session.drainEvents()).toEqual([]);
  });

  it("never exposes cookies, headers, bodies, internals, or unprojected events", async () => {
    const { webContents, emitMessage } = eventingWebContents();
    const session = policyBackedSession(webContents);
    await session.attach();

    for (const event of redactionFixture.events) {
      emitMessage(event.method, event.params);
    }

    const drained = session.drainEvents();
    expect(drained).toHaveLength(2);
    expect(drained[0]).toEqual(
      expect.objectContaining({
        method: "Network.requestWillBeSent",
        kind: "network",
        url: "https://example.com/api/resource",
        requestMethod: "POST",
      }),
    );
    expect(drained[1]).toEqual(
      expect.objectContaining({
        method: "Network.responseReceived",
        kind: "network",
        url: "https://example.com/api/resource",
        status: 200,
      }),
    );

    const serialized = JSON.stringify(drained);
    for (const marker of redactionFixture.secretMarkers) {
      expect(serialized).not.toContain(marker);
    }
    for (const forbiddenKey of [
      "params",
      "headers",
      "postData",
      "body",
      "sessionId",
      "frameId",
      "requestId",
      "Cookie",
      "Authorization",
    ]) {
      expect(serialized).not.toContain(forbiddenKey);
    }
  });
});

describe("SEC-03 agent CDP transport boundary", () => {
  const caller = { tabId: "tab-1", toolName: "browser_cdp", agentSessionId: "agent-1" };

  it("denies a direct raw-CDP bypass before it reaches the transport", async () => {
    const { webContents, sendCommand } = transportBackedWebContents();
    const session = policyBackedSession(webContents);
    await session.attach();
    sendCommand.mockClear();

    await expect(session.sendAgent("Target.createTarget", {}, undefined, caller)).rejects.toThrow(
      /method-outside-exact-catalog/,
    );
    expect(sendCommand).not.toHaveBeenCalled();
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({
        decision: "deny",
        method: "Target.createTarget",
        reason: "method-outside-exact-catalog",
        tabId: "tab-1",
        targetId: "target-1",
        rootSessionId: "root-session",
      }),
    ]);
  });

  it("passes the complete transport-bound input to the admission decision", async () => {
    const { webContents, sendCommand } = transportBackedWebContents();
    const inputs: unknown[] = [];
    const session = new CdpSession(webContents, async (input) => {
      inputs.push(input);
      return { allowed: true, reason: "within-page-automation-contract", readOnly: false };
    });
    await session.attach();
    sendCommand.mockClear();
    const params = { expression: "window.location.href", returnByValue: true };

    await session.sendAgent("Runtime.evaluate", params, undefined, caller);

    expect(inputs).toEqual([
      {
        method: "Runtime.evaluate",
        params,
        target: {
          tabId: "tab-1",
          targetId: "target-1",
          rootSessionId: "root-session",
        },
        caller: {
          surface: "agent",
          toolName: "browser_cdp",
          agentSessionId: "agent-1",
        },
        protocol: { chromiumVersion: CDP_METHOD_CATALOG_AUDITED_CHROMIUM },
      },
    ]);
    expect(sendCommand).toHaveBeenCalledWith("Runtime.evaluate", params, undefined);
  });

  it("fails closed before WebContents when the Rust decision bridge is unavailable", async () => {
    const { webContents, sendCommand } = transportBackedWebContents();
    const session = new CdpSession(webContents, async () => {
      throw new Error("bridge down");
    });
    await session.attach();
    sendCommand.mockClear();

    await expect(session.sendAgent("DOM.getDocument", {}, undefined, caller)).rejects.toThrow(
      /rust-decision-unavailable/,
    );
    expect(sendCommand).not.toHaveBeenCalled();
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({
        decision: "deny",
        method: "DOM.getDocument",
        reason: "rust-decision-unavailable",
      }),
    ]);
  });

  it("denies a foreign or forged sessionId even for a catalogued method", async () => {
    const { webContents, sendCommand } = transportBackedWebContents();
    const session = policyBackedSession(webContents);
    await session.attach();
    sendCommand.mockClear();

    await expect(
      session.sendAgent("Runtime.evaluate", { expression: "1" }, "forged-session", caller),
    ).rejects.toThrow(/not a child session/);
    expect(sendCommand).not.toHaveBeenCalled();
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({
        decision: "deny",
        method: "Runtime.evaluate",
        reason: "foreign-or-unknown-session",
        sessionId: "forged-session",
      }),
    ]);
  });

  it("accepts the root session and a child session observed through Target.attachedToTarget", async () => {
    const { webContents, sendCommand, emitMessage } = transportBackedWebContents();
    const session = policyBackedSession(webContents);
    await session.attach();
    emitMessage("Target.attachedToTarget", {
      sessionId: "child-session",
      targetInfo: { targetId: "frame-target" },
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith(
        "Target.setAutoAttach",
        expect.anything(),
        "child-session",
      );
    });
    sendCommand.mockClear();

    await session.sendAgent("Runtime.evaluate", { expression: "1" }, undefined, caller);
    await session.sendAgent("Runtime.evaluate", { expression: "2" }, "child-session", caller);

    expect(sendCommand).toHaveBeenNthCalledWith(
      1,
      "Runtime.evaluate",
      { expression: "1" },
      undefined,
    );
    expect(sendCommand).toHaveBeenNthCalledWith(
      2,
      "Runtime.evaluate",
      { expression: "2" },
      "child-session",
    );
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({ decision: "allow", reason: "within-page-automation-contract" }),
      expect.objectContaining({
        decision: "allow",
        reason: "within-page-automation-contract",
        sessionId: "child-session",
      }),
    ]);
  });

  it("denies agent calls when transport target context is absent", async () => {
    const { webContents } = eventingWebContents();
    const session = policyBackedSession(webContents);

    await expect(session.sendAgent("Runtime.evaluate", {}, undefined, caller)).rejects.toThrow(
      /target is unavailable/,
    );
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({ decision: "deny", reason: "missing-target-context" }),
    ]);
  });

  it("denies agent calls when the real browser version diverges from the audited runtime", async () => {
    const { webContents, sendCommand } = transportBackedWebContents("0.0.0.0");
    const session = policyBackedSession(webContents);
    await session.attach();
    sendCommand.mockClear();

    await expect(session.sendAgent("Runtime.evaluate", {}, undefined, caller)).rejects.toThrow(
      /protocol-version-mismatch/,
    );
    expect(sendCommand).not.toHaveBeenCalled();
    expect(session.drainAdmissionTelemetry()).toEqual([
      expect.objectContaining({ decision: "deny", reason: "protocol-version-mismatch" }),
    ]);
  });

  it("keeps privileged browser bookkeeping on the typed internal channel", async () => {
    const { webContents, sendCommand } = transportBackedWebContents();
    const session = policyBackedSession(webContents);
    sendCommand.mockClear();

    await session.sendInternal("Target.setAutoAttach", { autoAttach: true, flatten: true });

    expect(sendCommand).toHaveBeenCalledWith(
      "Target.setAutoAttach",
      { autoAttach: true, flatten: true },
      undefined,
    );
    expect(session.drainAdmissionTelemetry()).toEqual([]);
  });
});

describe("cdp session concurrent attach serialization", () => {
  it("a concurrent ensureAttached never resolves before domain enablement completes", async () => {
    // The FIRST domain-enable command is held in flight so the first attach
    // is provably still inside enableRoot when the second readiness caller
    // arrives; every later command resolves immediately.
    let attached = false;
    const firstCommandRelease: Array<(() => void) | null> = [null];
    let firstCommandSeen = false;
    const sendCommand = vi.fn(() => {
      if (!firstCommandSeen) {
        firstCommandSeen = true;
        return new Promise<Record<string, unknown>>((resolve) => {
          firstCommandRelease[0] = () => resolve({});
        });
      }
      return Promise.resolve({});
    });
    const dbg = {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
      },
      on: () => undefined,
      sendCommand,
    };
    const webContents = { debugger: dbg } as unknown as WebContents;
    const session = new CdpSession(webContents);

    const first = session.attach();
    await new Promise((resolve) => setImmediate(resolve));
    expect(sendCommand).toHaveBeenCalled();
    expect(firstCommandRelease[0]).not.toBeNull();

    // Second concurrent readiness caller: without serialization it would
    // observe attached=true and resolve immediately while enableRoot hangs.
    let secondResolved = false;
    const second = session.ensureAttached().then(() => {
      secondResolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(secondResolved).toBe(false);

    // Release the held command; both callers resolve only now. The array
    // indirection keeps the closure-assigned callback out of TS's null
    // narrowing without a forbidden non-null assertion.
    firstCommandRelease[0]?.();
    await first;
    await second;
    expect(secondResolved).toBe(true);
  });
});

describe("cdp session remote transport readiness", () => {
  function remoteLikeWebContents(options: {
    attachReady: () => Promise<void>;
    sendCommand?: ReturnType<typeof vi.fn>;
  }): { webContents: WebContents; sendCommand: ReturnType<typeof vi.fn> } {
    let attached = false;
    const sendCommand = options.sendCommand ?? vi.fn(async () => ({}));
    const dbg = {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
      },
      on: () => undefined,
      sendCommand,
      modusAttachReady: options.attachReady,
    };
    return { webContents: { debugger: dbg } as unknown as WebContents, sendCommand };
  }

  it("keeps attach pending and sends no enable command while remote transport readiness is pending", async () => {
    let releaseReady: () => void = () => undefined;
    const readyGate = new Promise<void>((resolvePromise) => {
      releaseReady = resolvePromise;
    });
    const { webContents, sendCommand } = remoteLikeWebContents({
      attachReady: () => readyGate,
    });
    const session = new CdpSession(webContents);
    let attachResolved = false;
    const attachPromise = session.attach().then(() => {
      attachResolved = true;
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 30));
    expect(attachResolved).toBe(false);
    // Domains are never enabled before the real transport session exists:
    // this is the exact regression of the fire-and-forget remote attach.
    expect(sendCommand).not.toHaveBeenCalled();
    releaseReady();
    await attachPromise;
    expect(attachResolved).toBe(true);
    expect(sendCommand).toHaveBeenCalledWith("Page.enable", {});
  });

  it("rejects attach when remote transport readiness fails instead of reporting readiness", async () => {
    const { webContents, sendCommand } = remoteLikeWebContents({
      attachReady: async () => {
        throw new Error("remote chromium attach failed");
      },
    });
    const session = new CdpSession(webContents);
    await expect(session.attach()).rejects.toThrow("remote chromium attach failed");
    expect(sendCommand).not.toHaveBeenCalled();
    expect(session.isAttached).toBe(false);
  });

  it("rejects attach when a required root domain enable fails", async () => {
    const sendCommand = vi.fn(async (method: string) => {
      if (method === "Network.enable") {
        throw new Error("target closed mid-enable");
      }
      return {};
    });
    const { webContents } = remoteLikeWebContents({
      attachReady: async () => undefined,
      sendCommand,
    });
    const session = new CdpSession(webContents);
    await expect(session.attach()).rejects.toThrow("target closed mid-enable");
    expect(session.isAttached).toBe(false);
  });

  it("tolerates unsupported optional bookkeeping domains while requiring root domains", async () => {
    const sendCommand = vi.fn(async (method: string) => {
      if (method === "Accessibility.enable" || method === "Target.setAutoAttach") {
        throw new Error("unsupported on this target");
      }
      return {};
    });
    const { webContents } = remoteLikeWebContents({
      attachReady: async () => undefined,
      sendCommand,
    });
    const session = new CdpSession(webContents);
    await session.attach();
    expect(session.isAttached).toBe(true);
  });
});
