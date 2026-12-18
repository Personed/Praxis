import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const probe = readFileSync(
  join(__dirname, "../../src-tauri/src/security_runtime_probe.js"),
  "utf8",
);

afterEach(() => {
  vi.useRealTimers();
});

function mount() {
  vi.useFakeTimers();
  const events: string[] = [];
  const document = Object.assign(new EventTarget(), {
    readyState: "complete",
    getElementsByTagName: () => [],
  });
  class Socket extends EventTarget {
    constructor(_url: string) {
      super();
    }
  }
  const window = {
    location: { href: "http://127.0.0.1:8081/" },
    __MODUS_RPC__: { port: 4711 },
    WebSocket: Socket,
  };
  Object.assign(window, { top: window });
  runInNewContext(probe, {
    window,
    document,
    URL,
    setTimeout,
    Blob: class {
      constructor(public parts: string[]) {}
    },
    navigator: {
      sendBeacon: (_url: string, data: { parts: string[] }) => {
        events.push(JSON.parse(data.parts[0] ?? "{}").type);
        return true;
      },
    },
  });
  const renderer = () =>
    Reflect.get(window, "__MODUS_SECURITY_RUNTIME_PROBE__").emit("renderer-boot");
  const connect = (port = 4711) => {
    const socket = new window.WebSocket(`ws://127.0.0.1:${port}/`);
    socket.dispatchEvent(new Event("open"));
  };
  return { events, renderer, connect };
}

it.each(["renderer", "socket"])("waits for both startup signals when %s arrives first", (first) => {
  const { events, renderer, connect } = mount();
  const [start, finish] =
    first === "renderer" ? ([renderer, connect] as const) : ([connect, renderer] as const);
  start();
  vi.advanceTimersByTime(2000);
  expect(events).not.toContain("probe-complete");
  finish();
  vi.advanceTimersByTime(1500);
  expect(events).toContain("probe-complete");
  vi.advanceTimersByTime(45000);
  expect(events.filter((event) => event === "probe-complete")).toHaveLength(1);
  expect(events).not.toContain("renderer-boot-timeout");
});

it("does not accept unrelated sockets as proof of a sidecar connection", () => {
  const { events, renderer, connect } = mount();
  connect(8082);
  renderer();
  vi.advanceTimersByTime(2000);
  expect(events).not.toContain("sidecar-websocket-open");
  expect(events).not.toContain("probe-complete");
  vi.advanceTimersByTime(45000);
  expect(events).toContain("probe-complete");
});

it("records a timeout when the renderer never commits", () => {
  const { events, connect } = mount();
  connect();
  vi.advanceTimersByTime(12000);
  expect(events).toContain("renderer-boot-timeout");
  expect(events).not.toContain("renderer-boot");
});
