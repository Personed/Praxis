/** Probe-only product IPC client. It deliberately crosses the real renderer
 * WebSocket/RPC transport into the sidecar IPC registry; direct internal calls
 * to product services or stores are outside this boundary. */

export type ProductIpcTransportResult<T = unknown> = {
  value: T;
  transport: "renderer_or_host_to_sidecar_websocket_rpc_dispatch";
};

export async function invokeProductIpcOverWebsocket<T = unknown>(input: {
  port: number;
  token: string;
  channel: string;
  args?: unknown[];
  timeoutMs?: number;
}): Promise<ProductIpcTransportResult<T>> {
  if (!Number.isInteger(input.port) || input.port <= 0 || !input.token) {
    throw new Error("product IPC reverse transport endpoint is unavailable");
  }
  const timeoutMs = input.timeoutMs ?? 10_000;
  const url = `ws://127.0.0.1:${input.port}/?token=${encodeURIComponent(input.token)}&events=0`;
  const socket = new WebSocket(url);
  const id = 1;
  try {
    return await new Promise<ProductIpcTransportResult<T>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`product IPC transport timed out invoking ${input.channel}`));
        socket.close();
      }, timeoutMs);
      socket.onerror = () => {
        clearTimeout(timeout);
        reject(new Error(`product IPC transport could not connect for ${input.channel}`));
      };
      socket.onclose = () => {
        clearTimeout(timeout);
        reject(new Error(`product IPC transport closed before ${input.channel} settled`));
      };
      socket.onopen = () => {
        socket.send(
          JSON.stringify({ type: "invoke", id, channel: input.channel, args: input.args ?? [] }),
        );
      };
      socket.onmessage = (event) => {
        let message: { type?: string; id?: number; value?: T; error?: string };
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.id !== id) return;
        clearTimeout(timeout);
        socket.close();
        if (message.type === "result") {
          resolve({
            value: message.value as T,
            transport: "renderer_or_host_to_sidecar_websocket_rpc_dispatch",
          });
        } else {
          reject(new Error(message.error ?? `product IPC invocation failed: ${input.channel}`));
        }
      };
    });
  } finally {
    try {
      socket.close();
    } catch {
      // Close is best effort after settlement.
    }
  }
}
