import { describe, expect, it, vi } from "vitest";
import { broadcastEvent } from "./bus";
import {
  redactRequestUrl,
  rpcConnectionEventChannels,
  rpcConnectionReceivesEvents,
  startRpcServer,
} from "./rpc";

describe("redactRequestUrl", () => {
  it("drops the query so the RPC token never reaches logs", () => {
    expect(redactRequestUrl("/?token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/rpc?a=1&token=secret#x")).toBe("/rpc?<redacted>");
    expect(redactRequestUrl("/#token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/health")).toBe("/health");
    expect(redactRequestUrl(undefined)).toBe("/");
  });
});

describe("rpcConnectionReceivesEvents", () => {
  it("keeps broadcasts by default and opts out RPC-only connections", () => {
    expect(rpcConnectionReceivesEvents("/?token=secret")).toBe(true);
    expect(rpcConnectionReceivesEvents(undefined)).toBe(true);
    expect(rpcConnectionReceivesEvents("/?token=secret&events=0")).toBe(false);
  });
});

describe("rpcConnectionEventChannels", () => {
  it("keeps every event by default and filters an explicit comma-separated allowlist", () => {
    expect(rpcConnectionEventChannels("/?token=secret")).toBeNull();
    expect(rpcConnectionEventChannels(undefined)).toBeNull();
    expect([
      ...(rpcConnectionEventChannels("/?token=secret&channels=terminal:event") ?? []),
    ]).toEqual(["terminal:event"]);
    expect([
      ...(rpcConnectionEventChannels("/?token=secret&channels=terminal:event, automation:event") ??
        []),
    ]).toEqual(["terminal:event", "automation:event"]);
  });
});

describe("startRpcServer event filters", () => {
  it("delivers only allowlisted channels to filtered event sockets", async () => {
    const server = await startRpcServer(0, "secret");
    const open = (query: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${server.port}/${query}`);
        socket.addEventListener("open", () => resolve(socket), { once: true });
        socket.addEventListener("error", () => reject(new Error("websocket connection failed")), {
          once: true,
        });
      });
    const all = await open("?token=secret");
    const filtered = await open("?token=secret&channels=terminal:event");
    const allMessages: Array<{ channel?: string }> = [];
    const filteredMessages: Array<{ channel?: string }> = [];
    all.addEventListener("message", (event) => {
      allMessages.push(JSON.parse(String(event.data)));
    });
    filtered.addEventListener("message", (event) => {
      filteredMessages.push(JSON.parse(String(event.data)));
    });

    broadcastEvent("agent:event", { value: 1 });
    broadcastEvent("terminal:event", { value: 2 });

    await vi.waitFor(() => {
      expect(allMessages.map((message) => message.channel)).toEqual([
        "agent:event",
        "terminal:event",
      ]);
      expect(filteredMessages.map((message) => message.channel)).toEqual(["terminal:event"]);
    });

    all.close();
    filtered.close();
    server.close();
  });
});
