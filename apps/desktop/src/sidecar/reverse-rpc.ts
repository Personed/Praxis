/**
 * Node client for the Rust reverse-RPC listener. One loopback TCP connection
 * carries newline-delimited JSON frames multiplexed by invocation id; aborting
 * an invocation sends a cancel frame, and closing the socket cancels its
 * remaining server-side work.
 */
import { createConnection, type Socket } from "node:net";
import {
  recordTerminalReverseConnect,
  recordTerminalReverseConnectError,
  recordTerminalReverseDisconnect,
} from "../main/terminal/terminal-rollout-diagnostics";

export type ReverseRpcErrorBody = {
  message: string;
  name?: string;
};

type ServerFrame =
  | { type: "result"; id: string; value: unknown }
  | { type: "error"; id: string; error: ReverseRpcErrorBody };

type PendingInvocation = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
};

function abortError(): Error {
  const error = new Error("Operation aborted.");
  error.name = "AbortError";
  return error;
}

function reverseRpcError(body: ReverseRpcErrorBody): Error {
  const error = new Error(body.message);
  if (body.name !== undefined) error.name = body.name;
  return error;
}

export class ReverseRpcClient {
  private socket: Socket | undefined;
  private connectPromise: Promise<Socket> | undefined;
  private buffer = "";
  private nextId = 0;
  private disconnected = false;
  private readonly pending = new Map<string, PendingInvocation>();

  constructor(
    private readonly options: {
      port: number;
      token: string;
      host?: string;
      /** Only the terminal owner bridge reports terminal rollout diagnostics. */
      diagnostics?: "terminal" | "none";
    },
  ) {}

  async invoke<T>(operation: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    const socket = await this.connect();
    const id = String(++this.nextId);
    return await new Promise<T>((resolve, reject) => {
      const finish = (error?: Error, value?: unknown): void => {
        this.pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(value as T);
      };
      const onAbort = (): void => {
        if (!this.pending.has(id)) return;
        this.write(socket, { type: "cancel", id });
        finish(abortError());
      };
      this.pending.set(id, {
        resolve: (value) => finish(undefined, value),
        reject: (error) => finish(error),
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.write(socket, {
        type: "invoke",
        id,
        token: this.options.token,
        operation,
        params,
      });
      if (signal?.aborted) onAbort();
    });
  }

  close(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.connectPromise = undefined;
    socket?.destroy();
    this.rejectAll(new Error("Reverse RPC connection closed."));
  }

  private connect(): Promise<Socket> {
    if (this.socket && !this.socket.destroyed) return Promise.resolve(this.socket);
    if (!this.connectPromise) {
      const connectPromise = new Promise<Socket>((resolve, reject) => {
        const socket = createConnection({
          port: this.options.port,
          host: this.options.host ?? "127.0.0.1",
        });
        socket.setNoDelay(true);
        const onConnectError = (error: Error): void => {
          socket.removeListener("connect", onConnect);
          if (this.connectPromise === connectPromise) {
            this.connectPromise = undefined;
          }
          if (this.options.diagnostics === "terminal") recordTerminalReverseConnectError(error);
          reject(error);
        };
        const onConnect = (): void => {
          socket.removeListener("error", onConnectError);
          const reconnected = this.disconnected;
          this.disconnected = false;
          if (this.options.diagnostics === "terminal") recordTerminalReverseConnect(reconnected);
          this.attach(socket);
          resolve(socket);
        };
        socket.once("error", onConnectError);
        socket.once("connect", onConnect);
      });
      this.connectPromise = connectPromise;
    }
    return this.connectPromise;
  }

  private attach(socket: Socket): void {
    this.socket = socket;
    this.buffer = "";
    socket.on("data", (chunk: Buffer) => this.acceptData(chunk));
    socket.on("error", () => {
      // `close` follows and rejects pending invocations exactly once.
    });
    socket.on("close", () => {
      if (this.socket === socket) this.socket = undefined;
      this.connectPromise = undefined;
      this.disconnected = true;
      if (this.options.diagnostics === "terminal") recordTerminalReverseDisconnect();
      this.rejectAll(new Error("Reverse RPC connection closed."));
    });
  }

  private acceptData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim().length === 0) continue;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(line) as ServerFrame;
      } catch {
        continue;
      }
      const invocation = this.pending.get(frame.id);
      if (!invocation) continue;
      if (frame.type === "result") invocation.resolve(frame.value);
      else invocation.reject(reverseRpcError(frame.error));
    }
  }

  private write(socket: Socket, frame: Record<string, unknown>): void {
    socket.write(`${JSON.stringify(frame)}\n`);
  }

  private rejectAll(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const invocation of pending) {
      invocation.cleanup();
      invocation.reject(error);
    }
  }
}
