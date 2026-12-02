import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetTerminalRolloutDiagnosticsForTest,
  terminalRolloutDiagnostics,
} from "../main/terminal/terminal-rollout-diagnostics";
import { ReverseRpcClient } from "./reverse-rpc";
import { TerminalReverseOperations } from "./terminal-reverse";

async function startEchoServer(): Promise<{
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
        const frame = JSON.parse(line) as Record<string, unknown>;
        frames.push(frame);
        if (frame.type === "invoke") {
          const value =
            frame.operation === "terminal.read" &&
            (frame.params as Record<string, unknown>).terminalId === "missing"
              ? null
              : frame.operation === "terminal.kill"
                ? true
                : frame.params;
          socket.write(`${JSON.stringify({ type: "result", id: frame.id, value })}\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, frames };
}

describe("TerminalReverseOperations", () => {
  let server: Server | undefined;

  afterEach(async () => {
    resetTerminalRolloutDiagnosticsForTest();
    vi.restoreAllMocks();
    if (server) await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  });

  it("uses the narrow terminal operation names and payload shapes", async () => {
    const started = await startEchoServer();
    server = started.server;
    const client = new ReverseRpcClient({ port: started.port, token: "secret" });
    const operations = new TerminalReverseOperations(client);

    await operations.runAgentCommand({ command: "echo ok" });
    await operations.readTerminal({ terminalId: "t", sinceCursor: 3 });
    await operations.listTerminals();
    await operations.summarizeTerminals({ sessionId: "s", workspaceId: "w" });
    await operations.renderTerminal("t");
    await operations.writeTerminal("t", "x");
    await expect(operations.killTerminal("t")).resolves.toBe(true);
    client.close();

    expect(started.frames.map((frame) => frame.operation)).toEqual([
      "terminal.run",
      "terminal.read",
      "terminal.list",
      "terminal.summarize",
      "terminal.render",
      "terminal.write",
      "terminal.kill",
    ]);
    expect(started.frames[3]?.params).toEqual({ sessionId: "s", workspaceId: "w" });
    expect(started.frames[4]?.params).toEqual({ terminalId: "t" });
    expect(started.frames[5]?.params).toEqual({ terminalId: "t", data: "x" });
    expect(started.frames[6]?.params).toEqual({ terminalId: "t" });
  });

  it("records bounded operation failure and recovery metadata", async () => {
    const client = {
      invoke: vi
        .fn()
        .mockRejectedValueOnce(new TypeError("sensitive detail intentionally hidden"))
        .mockResolvedValueOnce(null),
      close: vi.fn(),
    } as unknown as ReverseRpcClient;
    const operations = new TerminalReverseOperations(client);

    await expect(operations.readTerminal({ terminalId: "t" })).rejects.toMatchObject({
      name: "TypeError",
    });
    await expect(operations.readTerminal({ terminalId: "t" })).resolves.toBeUndefined();

    expect(terminalRolloutDiagnostics().reverse.operations.read).toMatchObject({
      successes: 1,
      failures: 1,
      aborts: 0,
      recoveries: 1,
      lastErrorKind: "TypeError",
    });
    expect(JSON.stringify(terminalRolloutDiagnostics())).not.toContain(
      "sensitive detail intentionally hidden",
    );
  });

  it("maps a missing terminal read from JSON null back to undefined", async () => {
    const started = await startEchoServer();
    server = started.server;
    const client = new ReverseRpcClient({ port: started.port, token: "secret" });
    const operations = new TerminalReverseOperations(client);

    await expect(operations.readTerminal({ terminalId: "missing" })).resolves.toBeUndefined();
    client.close();
  });
  it("batches split emoji writes and sends complete Unicode", async () => {
    const started = await startEchoServer();
    server = started.server;
    const client = new ReverseRpcClient({ port: started.port, token: "secret" });
    const operations = new TerminalReverseOperations(client);

    await operations.writeTerminal("t", `echo RENDER_UNICODE_${"🚀".charAt(0)}`);
    expect(started.frames).toHaveLength(1);
    expect(started.frames[0]?.params).toEqual({
      terminalId: "t",
      data: "echo RENDER_UNICODE_",
    });
    await operations.writeTerminal("t", "🚀".charAt(1));
    await operations.writeTerminal("t", " ascii\n");
    client.close();

    expect(started.frames.slice(1).map((frame) => frame.params)).toEqual([
      { terminalId: "t", data: "🚀" },
      { terminalId: "t", data: " ascii\n" },
    ]);
  });
});
