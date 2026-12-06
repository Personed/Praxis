import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  fetchWeb,
  isBlockedWebAddress,
  validatingWebFetchLookup,
  type WebFetchTransportResponse,
} from "./web-service";

function response(
  body: string | Buffer | Array<Buffer>,
  init: { status?: number; headers?: Record<string, string>; stream?: Readable } = {},
): WebFetchTransportResponse {
  return {
    statusCode: init.status ?? 200,
    headers: init.headers ?? { "content-type": "text/plain" },
    stream:
      init.stream ??
      Readable.from(Array.isArray(body) ? body : [typeof body === "string" ? body : body]),
  };
}

function transportReturning(
  responses: WebFetchTransportResponse[],
  calls: string[] = [],
): (url: URL) => Promise<WebFetchTransportResponse> {
  return async (url: URL) => {
    calls.push(url.toString());
    const next = responses.shift();
    if (!next) {
      throw new Error(`unexpected request to ${url}`);
    }
    return next;
  };
}

describe("web_fetch SSRF protection", () => {
  it.each([
    "http://127.0.0.1",
    "http://2130706433",
    "http://0x7f.1",
    "http://10.0.0.8",
    "http://172.16.0.1",
    "http://192.168.1.1",
    "http://169.254.1.1",
    "http://224.0.0.1",
    "http://240.0.0.1",
    "http://[::1]",
    "http://[::ffff:127.0.0.1]",
    "http://[fc00::1]",
    "http://[fe80::1]",
    "http://[ff02::1]",
    "http://localhost",
    "http://service.localhost",
  ])("fails closed before requesting %s", async (url) => {
    const calls: string[] = [];
    const transport = transportReturning([], calls);
    await expect(fetchWeb(url, "text", undefined, { transport })).rejects.toThrow(/blocked|local/i);
    expect(calls).toEqual([]);
  });

  it.each([
    "file:///etc/passwd",
    "ftp://example.com/x",
    "javascript:alert(1)",
  ])("rejects non-http(s) URL %s", async (url) => {
    await expect(
      fetchWeb(url, "text", undefined, { transport: transportReturning([]) }),
    ).rejects.toThrow(/http|invalid/i);
  });

  it("blocks a redirect to a private address before following it", async () => {
    const calls: string[] = [];
    const transport = transportReturning(
      [
        response("", {
          status: 302,
          headers: { location: "http://127.0.0.1/internal" },
        }),
      ],
      calls,
    );

    await expect(
      fetchWeb("https://public.example/start", "text", undefined, { transport }),
    ).rejects.toThrow(/blocked non-public IP/i);
    expect(calls).toEqual(["https://public.example/start"]);
  });

  it("validates every redirect in a chain", async () => {
    const calls: string[] = [];
    const transport = transportReturning(
      [
        response("", { status: 301, headers: { location: "/next" } }),
        response("", { status: 302, headers: { location: "http://10.1.2.3/private" } }),
      ],
      calls,
    );

    await expect(
      fetchWeb("https://public.example/start", "text", undefined, { transport }),
    ).rejects.toThrow(/blocked non-public IP/i);
    expect(calls).toEqual(["https://public.example/start", "https://public.example/next"]);
  });

  it("blocks a redirect to a non-http(s) scheme before following it", async () => {
    const calls: string[] = [];
    const transport = transportReturning(
      [response("", { status: 302, headers: { location: "file:///etc/passwd" } })],
      calls,
    );

    await expect(
      fetchWeb("https://public.example/start", "text", undefined, { transport }),
    ).rejects.toThrow(/only allows http/i);
    expect(calls).toEqual(["https://public.example/start"]);
  });

  it("bounds redirect chains", async () => {
    const calls: string[] = [];
    const transport = async (url: URL) => {
      calls.push(url.toString());
      return response("", { status: 302, headers: { location: "/next" } });
    };

    await expect(
      fetchWeb("https://public.example/start", "text", undefined, { transport }),
    ).rejects.toThrow(/exceeded 5 redirects/);
    expect(calls.length).toBe(6);
  });

  it("follows a public redirect chain and returns the final body", async () => {
    const calls: string[] = [];
    const transport = transportReturning(
      [response("", { status: 301, headers: { location: "/next" } }), response("final body")],
      calls,
    );

    const result = await fetchWeb("https://public.example/start", "text", undefined, { transport });
    expect(result.content).toBe("final body");
    expect(calls).toEqual(["https://public.example/start", "https://public.example/next"]);
  });

  it("caps streaming at 5 MiB before materializing the remainder", async () => {
    const first = Buffer.alloc(4 * 1024 * 1024, "a");
    const second = Buffer.alloc(4 * 1024 * 1024, "b");
    const stream = Readable.from([first, second]);
    const result = await fetchWeb("https://public.example/large", "text", undefined, {
      transport: transportReturning([
        response("", {
          headers: { "content-type": "text/plain" },
          stream,
        }),
      ]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
    expect(stream.destroyed).toBe(true);
  });

  it("does not mark an exact 5 MiB response as truncated", async () => {
    const exact = Buffer.alloc(5 * 1024 * 1024, "x");
    const result = await fetchWeb("https://public.example/exact", "text", undefined, {
      transport: transportReturning([response("", { stream: Readable.from([exact]) })]),
    });

    expect(result.truncated).toBe(false);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
  });

  it("decompresses gzip while enforcing the output byte cap", async () => {
    const { gzipSync } = await import("node:zlib");
    const compressed = gzipSync(Buffer.alloc(6 * 1024 * 1024, "z"));
    const result = await fetchWeb("https://public.example/gzip", "text", undefined, {
      transport: transportReturning([
        response("", {
          headers: { "content-type": "text/plain", "content-encoding": "gzip" },
          stream: Readable.from([compressed]),
        }),
      ]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
  });

  it("fails closed for exact response errors without reading the body", async () => {
    const stream = Readable.from(["secret"]);
    await expect(
      fetchWeb("https://public.example/error", "text", undefined, {
        transport: transportReturning([response("", { status: 500, stream })]),
      }),
    ).rejects.toThrow(/HTTP 500/);
    expect(stream.destroyed).toBe(true);
  });
});

describe("web_fetch IP classification", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.10.10",
    "100.64.0.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2002:7f00:1::",
    "2002:a00:1::",
    "::5efe:127.0.0.1",
  ])("blocks %s", (address) => {
    expect(isBlockedWebAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("allows public %s", (address) => {
    expect(isBlockedWebAddress(address)).toBe(false);
  });
});

describe("validatingWebFetchLookup", () => {
  it("rejects localhost DNS results at connection lookup time", async () => {
    await expect(
      new Promise((resolve, reject) => {
        validatingWebFetchLookup("localhost", {}, (error, address) => {
          if (error) {
            reject(error);
          } else {
            resolve(address);
          }
        });
      }),
    ).rejects.toThrow(/blocked non-public resolved address/);
  });
});

describe("web_fetch streaming cap enforcement", () => {
  function countedStream(chunks: Buffer[]) {
    let bytesConsumed = 0;
    const stream = new Readable({
      read() {
        const next = chunks.shift();
        if (!next) {
          this.push(null);
          return;
        }
        bytesConsumed += next.length;
        this.push(next);
      },
    });
    return { stream, consumed: () => bytesConsumed };
  }

  it("repro 7MiB/5MiB: bytes consumed stay within limit + one chunk", async () => {
    const chunks = Array.from({ length: 7 }, () => Buffer.alloc(1024 * 1024, "r"));
    const { stream, consumed } = countedStream(chunks);
    const result = await fetchWeb("https://public.example/repro", "text", undefined, {
      transport: transportReturning([response("", { stream })]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
    expect(consumed()).toBeLessThanOrEqual(6 * 1024 * 1024);
    expect(stream.destroyed).toBe(true);
  });

  it("enforces the cap for chunked bodies without Content-Length", async () => {
    const chunks = Array.from({ length: 8 }, () => Buffer.alloc(1024 * 1024, "c"));
    const { stream, consumed } = countedStream(chunks);
    const result = await fetchWeb("https://public.example/chunked", "text", undefined, {
      transport: transportReturning([
        response("", { headers: { "content-type": "text/plain" }, stream }),
      ]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
    expect(consumed()).toBeLessThanOrEqual(6 * 1024 * 1024);
  });

  it("ignores a false small Content-Length and still caps by measured bytes", async () => {
    const chunks = Array.from({ length: 7 }, () => Buffer.alloc(1024 * 1024, "f"));
    const { stream, consumed } = countedStream(chunks);
    const result = await fetchWeb("https://public.example/lying", "text", undefined, {
      transport: transportReturning([
        response("", {
          headers: { "content-type": "text/plain", "content-length": "1024" },
          stream,
        }),
      ]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
    expect(consumed()).toBeLessThanOrEqual(6 * 1024 * 1024);
  });

  it("aborts a gzip stream that expands beyond the cap without materializing it", async () => {
    const { gzipSync } = await import("node:zlib");
    const compressed = gzipSync(Buffer.alloc(20 * 1024 * 1024, "g"));
    const piece = Math.ceil(compressed.length / 4);
    const chunks = [0, 1, 2, 3].map((i) => compressed.subarray(i * piece, (i + 1) * piece));
    const { stream } = countedStream(chunks);
    const result = await fetchWeb("https://public.example/gzipbomb", "text", undefined, {
      transport: transportReturning([
        response("", {
          headers: { "content-type": "text/plain", "content-encoding": "gzip" },
          stream,
        }),
      ]),
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content)).toBe(5 * 1024 * 1024);
    expect(stream.destroyed).toBe(true);
  });

  it("caller cancellation mid-stream propagates and releases the stream", async () => {
    const controller = new AbortController();
    let pushed = 0;
    const stream = new Readable({
      read() {
        if (pushed === 1) {
          controller.abort();
        }
        pushed += 1;
        this.push(Buffer.alloc(1024 * 1024, "x"));
      },
    });

    await expect(
      fetchWeb("https://public.example/cancel", "text", undefined, {
        transport: transportReturning([response("", { stream })]),
        signal: controller.signal,
      }),
    ).rejects.toThrow(/aborted by caller/);
    expect(stream.destroyed).toBe(true);
  });

  it("a pre-aborted caller signal fails before consuming the body", async () => {
    const controller = new AbortController();
    controller.abort();
    const stream = Readable.from([Buffer.alloc(1024, "y")]);

    await expect(
      fetchWeb("https://public.example/preabort", "text", undefined, {
        transport: transportReturning([response("", { stream })]),
        signal: controller.signal,
      }),
    ).rejects.toThrow(/aborted by caller/);
  });
});

describe("web_fetch error classification", () => {
  it("gzip source error mid-stream rejects without uncaught exception or hang", async () => {
    const { gzipSync } = await import("node:zlib");
    const compressed = gzipSync(Buffer.alloc(2 * 1024 * 1024, "e"));
    const half = compressed.subarray(0, Math.floor(compressed.length / 2));
    const stream = new Readable({
      read() {
        if (half) {
          this.push(half);
        }
        process.nextTick(() => this.destroy(new Error("simulated connection reset")));
      },
    });
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", onUncaught);
    try {
      await expect(
        fetchWeb("https://public.example/gziperror", "text", undefined, {
          transport: transportReturning([
            response("", {
              headers: { "content-type": "text/plain", "content-encoding": "gzip" },
              stream,
            }),
          ]),
        }),
      ).rejects.toThrow(/connection reset/);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  }, 5000);

  it("timeout during body read is distinguished from caller cancellation", async () => {
    let pushedOnce = false;
    const neverEnding = new Readable({
      read() {
        if (!pushedOnce) {
          pushedOnce = true;
          this.push(Buffer.alloc(1024, "t"));
        }
      },
    });
    await expect(
      fetchWeb("https://public.example/slow", "text", 30, {
        transport: transportReturning([response("", { stream: neverEnding })]),
      }),
    ).rejects.toThrow(/timed out/);
    expect(neverEnding.destroyed).toBe(true);

    const controller = new AbortController();
    const cancellable = new Readable({
      read() {
        controller.abort();
        this.push(Buffer.alloc(64 * 1024, "c"));
      },
    });
    await expect(
      fetchWeb("https://public.example/canceldistinct", "text", undefined, {
        transport: transportReturning([response("", { stream: cancellable })]),
        signal: controller.signal,
      }),
    ).rejects.toThrow(/aborted by caller/);
  }, 5000);
});
