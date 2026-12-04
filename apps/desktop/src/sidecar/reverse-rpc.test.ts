import type { AddressInfo } from "node:net";
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetTerminalRolloutDiagnosticsForTest,
  terminalRolloutDiagnostics,
} from "../main/terminal/terminal-rollout-diagnostics";
import { ReverseRpcClient } from "./reverse-rpc";

type ServerOptions = {
  token?: string;
  port?: number;
  respond?(
    frame: { id: string; operation?: string; params?: unknown; type: string },
    socket: Socket,
  ): void;
};

async function startServer(options: ServerOptions = {}): Promise<{
  server: Server;
  port: number;
  frames: Array<Record<string, unknown>>;
}> {
  const frames: Array<Record<string, unknown>> = [];
  const server = createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const frame = JSON.parse(line) as Record<string, unknown> & { id: string; type: string };
        frames.push(frame);
        if (frame.type !== "invoke") continue;
        if (frame.token !== (options.token ?? "secret")) {
          socket.write(
            `${JSON.stringify({ type: "error", id: frame.id, error: { name: "Unauthorized", message: "bad token" } })}\n`,
          );
          continue;
        }
        options.respond?.(frame as never, socket);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, frames };
}

describe("ReverseRpcClient", () => {
  let server: Server | undefined;
  let client: ReverseRpcClient | undefined;

  afterEach(async () => {
    resetTerminalRolloutDiagnosticsForTest();
    client?.close();
    if (server) await new Promise((resolve) => server?.close(resolve));
    server = undefined;
    client = undefined;
  });

  it("multiplexes out-of-order results by id", async () => {
    const started = await startServer({
      respond(frame, socket) {
        const delay = (frame.params as { delay?: number }).delay ?? 0;
        setTimeout(() => {
          socket.write(
            `${JSON.stringify({ type: "result", id: frame.id, value: frame.params })}\n`,
          );
        }, delay);
      },
    });
    server = started.server;
    client = new ReverseRpcClient({ port: started.port, token: "secret", diagnostics: "terminal" });
    const slow = client.invoke("echo", { delay: 25, value: "slow" });
    const fast = client.invoke("echo", { delay: 1, value: "fast" });
    await expect(fast).resolves.toEqual({ delay: 1, value: "fast" });
    await expect(slow).resolves.toEqual({ delay: 25, value: "slow" });
  });

  it("propagates server error names and messages", async () => {
    const started = await startServer({ token: "other" });
    server = started.server;
    client = new ReverseRpcClient({ port: started.port, token: "secret", diagnostics: "terminal" });
    await expect(client.invoke("operation", {})).rejects.toMatchObject({
      name: "Unauthorized",
      message: "bad token",
    });
  });

  it("retries with a fresh connection after an initial connect failure", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    client = new ReverseRpcClient({ port, token: "secret", diagnostics: "terminal" });
    await expect(client.invoke("echo", { value: 1 })).rejects.toBeInstanceOf(Error);

    const started = await startServer({
      port,
      respond(frame, socket) {
        socket.write(`${JSON.stringify({ type: "result", id: frame.id, value: frame.params })}\n`);
      },
    });
    server = started.server;

    await expect(client.invoke("echo", { value: 2 })).resolves.toEqual({ value: 2 });
    expect(terminalRolloutDiagnostics().reverse.connectErrors).toBeGreaterThan(0);
  });

  it("records connection close and reconnect as bounded metadata", async () => {
    const started = await startServer({
      respond(frame, socket) {
        socket.write(`${JSON.stringify({ type: "result", id: frame.id, value: frame.params })}\n`);
      },
    });
    server = started.server;
    await new Promise((resolve) => setTimeout(resolve, 10));
    const before = terminalRolloutDiagnostics().reverse;
    client = new ReverseRpcClient({ port: started.port, token: "secret", diagnostics: "terminal" });

    await expect(client.invoke("echo", { value: 1 })).resolves.toEqual({ value: 1 });
    client.close();
    await expect.poll(() => terminalRolloutDiagnostics().reverse.disconnects).toBe(1);
    await expect(client.invoke("echo", { value: 2 })).resolves.toEqual({ value: 2 });

    const after = terminalRolloutDiagnostics().reverse;
    expect(after.connections).toBe(before.connections + 1);
    expect(after.disconnects).toBe(before.disconnects + 1);
    expect(after.reconnects).toBe(before.reconnects + 1);
    expect(after.connectErrors).toBe(before.connectErrors);
  });

  it("sends cancel and rejects locally when the caller aborts", async () => {
    const started = await startServer({ respond: () => undefined });
    server = started.server;
    client = new ReverseRpcClient({ port: started.port, token: "secret", diagnostics: "terminal" });
    const controller = new AbortController();
    const pending = client.invoke("wait", {}, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect
      .poll(() => started.frames.some((frame) => frame.type === "cancel"), { timeout: 500 })
      .toBe(true);
  });
});
