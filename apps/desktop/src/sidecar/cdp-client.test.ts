import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { CdpConnection } from "./cdp-client";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");
}

function serverFrame(payload: Buffer, opcode: number, fin: boolean): Buffer {
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = (fin ? 0x80 : 0) | opcode;
  return Buffer.concat([header, payload]);
}

describe("CdpConnection websocket framing", () => {
  let server: Server | undefined;
  let socket: Duplex | undefined;

  afterEach(async () => {
    socket?.destroy();
    await new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
    });
    server = undefined;
    socket = undefined;
  });

  it("reassembles fragmented CDP text messages", async () => {
    const event = JSON.stringify({
      method: "Page.screencastFrame",
      params: { data: "large-frame-payload", sessionId: 7 },
      sessionId: "session-1",
    });
    server = createServer();
    server.on("upgrade", (req, upgradeSocket) => {
      socket = upgradeSocket;
      const key = req.headers["sec-websocket-key"];
      upgradeSocket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${acceptKey(String(key))}\r\n\r\n`,
      );
      const midpoint = Math.floor(event.length / 2);
      const first = Buffer.from(event.slice(0, midpoint));
      const second = Buffer.from(event.slice(midpoint));
      setTimeout(() => {
        upgradeSocket.write(serverFrame(first, 0x1, false));
        upgradeSocket.write(serverFrame(second, 0x0, true));
      }, 10);
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test server port");

    const connection = await CdpConnection.connect(`ws://127.0.0.1:${address.port}/`);
    const received = new Promise<Record<string, unknown>>((resolve) => {
      connection.onEvent((cdpEvent) => resolve(cdpEvent.params));
    });

    await expect(received).resolves.toEqual({ data: "large-frame-payload", sessionId: 7 });
    connection.close();
  });
});
