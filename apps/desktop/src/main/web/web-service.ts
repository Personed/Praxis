import { lookup as dnsLookup } from "node:dns";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import TurndownService from "turndown";
import { buildAcceptLanguageHeader } from "../browser/browser-locale";
import { extractHtmlTitle, htmlToText, parseMcpToolResponse } from "./web-content";

/**
 * Built-in web access for the agent: real-time search + page fetch.
 *
 * Search rides the public MCP endpoints that opencode also uses — Exa first,
 * Parallel as fallback — so it works with zero configuration. API keys
 * (EXA_API_KEY / PARALLEL_API_KEY) are honored when present for higher limits,
 * and MODUS_WEBSEARCH_PROVIDER pins a provider explicitly.
 */

const SEARCH_TIMEOUT_MS = 25_000;
const FETCH_DEFAULT_TIMEOUT_MS = 30_000;
const FETCH_MAX_TIMEOUT_MS = 120_000;
const FETCH_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_RESULT_COUNT = 8;

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

type SearchProvider = {
  name: string;
  url(): string;
  tool: string;
  arguments(query: string, numResults: number): Record<string, unknown>;
  headers(): Record<string, string>;
};

const exaProvider: SearchProvider = {
  name: "exa",
  url: () =>
    process.env.EXA_API_KEY
      ? `https://mcp.exa.ai/mcp?exaApiKey=${encodeURIComponent(process.env.EXA_API_KEY)}`
      : "https://mcp.exa.ai/mcp",
  tool: "web_search_exa",
  arguments: (query, numResults) => ({
    query,
    type: "auto",
    numResults,
    livecrawl: "fallback",
  }),
  headers: () => ({}),
};

const parallelProvider: SearchProvider = {
  name: "parallel",
  url: () => "https://search.parallel.ai/mcp",
  tool: "web_search",
  arguments: (query) => ({ objective: query, search_queries: [query] }),
  headers: () =>
    process.env.PARALLEL_API_KEY ? { Authorization: `Bearer ${process.env.PARALLEL_API_KEY}` } : {},
};

/** Provider ladder, reordered by the optional env override. */
function searchProviders(): SearchProvider[] {
  const providers = [exaProvider, parallelProvider];
  const preferred = process.env.MODUS_WEBSEARCH_PROVIDER;
  providers.sort((a, b) => (a.name === preferred ? -1 : b.name === preferred ? 1 : 0));
  return providers;
}

async function callSearchProvider(
  provider: SearchProvider,
  query: string,
  numResults: number,
): Promise<string | undefined> {
  const response = await fetch(provider.url(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "modus/0.1.0",
      ...provider.headers(),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: provider.tool, arguments: provider.arguments(query, numResults) },
    }),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`${provider.name} search failed with HTTP ${response.status}`);
  }
  return parseMcpToolResponse(await response.text());
}

export type WebSearchResult = {
  provider: string;
  content: string;
};

/** Search the live web, falling back across providers until one answers. */
export async function searchWeb(query: string, numResults?: number): Promise<WebSearchResult> {
  const count = Math.max(1, Math.min(numResults ?? DEFAULT_RESULT_COUNT, 20));
  let lastError: unknown;

  for (const provider of searchProviders()) {
    try {
      const content = await callSearchProvider(provider, query, count);
      if (content?.trim()) {
        return { provider: provider.name, content: content.trim() };
      }
      lastError = new Error(`${provider.name} returned no results.`);
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    `Web search failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

export type WebFetchFormat = "markdown" | "text" | "html";

export type WebFetchResult = {
  url: string;
  title?: string | undefined;
  contentType: string;
  content: string;
  truncated: boolean;
};

let turndown: TurndownService | undefined;

function htmlToMarkdown(html: string): string {
  if (!turndown) {
    turndown = new TurndownService({
      headingStyle: "atx",
      hr: "---",
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
    });
    turndown.remove(["script", "style", "meta", "link", "noscript"]);
  }
  return turndown.turndown(html);
}

type HeaderValue = string | string[] | undefined;

export type WebFetchTransportResponse = {
  statusCode: number | undefined;
  headers: Record<string, HeaderValue>;
  stream: Readable;
};

type Lookup = NonNullable<import("node:net").TcpSocketConnectOpts["lookup"]>;

type WebFetchTransport = (
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  lookup: Lookup,
) => Promise<WebFetchTransportResponse>;

export type WebFetchDependencies = {
  transport?: WebFetchTransport;
  lookup?: Lookup;
  /** Caller cancellation signal; aborting releases the response stream. */
  signal?: AbortSignal;
};

const MAX_REDIRECTS = 5;

function parseIpv4(address: string): number[] | undefined {
  if (isIP(address) !== 4) {
    return undefined;
  }
  return address.split(".").map((part) => Number(part));
}

function numberAt(values: number[], index: number): number {
  return values[index] ?? 0;
}

function ipv4InCidr(bytes: number[], base: number[], prefix: number): boolean {
  const bits =
    (numberAt(bytes, 0) << 24) |
    (numberAt(bytes, 1) << 16) |
    (numberAt(bytes, 2) << 8) |
    numberAt(bytes, 3);
  const baseBits =
    (numberAt(base, 0) << 24) |
    (numberAt(base, 1) << 16) |
    (numberAt(base, 2) << 8) |
    numberAt(base, 3);
  const mask = prefix === 0 ? 0 : (-1 << (32 - prefix)) >>> 0;
  return (bits & mask) === (baseBits & mask);
}

const BLOCKED_IPV4_CIDRS: Array<[number[], number]> = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
];

function isBlockedIpv4(address: string): boolean {
  const bytes = parseIpv4(address);
  if (!bytes) {
    return true;
  }
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => ipv4InCidr(bytes, base, prefix));
}

function ipv4Units(bytes: number[]): [number, number] {
  return [
    ((numberAt(bytes, 0) << 8) | numberAt(bytes, 1)) >>> 0,
    ((numberAt(bytes, 2) << 8) | numberAt(bytes, 3)) >>> 0,
  ];
}

function parseIpv6Part(part: string): number[] | undefined {
  if (!part) {
    return [];
  }
  const tokens = part.split(":");
  if (tokens.some((token) => token.length === 0)) {
    return undefined;
  }
  const units: number[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.includes(".")) {
      if (index !== tokens.length - 1) {
        return undefined;
      }
      const ipv4 = parseIpv4(token);
      if (!ipv4) {
        return undefined;
      }
      units.push(...ipv4Units(ipv4));
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/i.test(token)) {
      return undefined;
    }
    units.push(Number.parseInt(token, 16));
  }
  return units;
}

function parseIpv6(address: string): number[] | undefined {
  const input = address.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const halves = input.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const left = parseIpv6Part(halves[0] ?? "");
  const right = parseIpv6Part(halves[1] ?? "");
  if (!left || !right) {
    return undefined;
  }
  const used = left.length + right.length;
  if (halves.length === 1) {
    return used === 8 ? left : undefined;
  }
  if (used > 7) {
    return undefined;
  }
  return [...left, ...Array.from({ length: 8 - used }, () => 0), ...right];
}

function ipv4FromLow32(high: number, low: number): string {
  return [(high >>> 8) & 0xff, high & 0xff, (low >>> 8) & 0xff, low & 0xff].join(".");
}

function isBlockedIpv6(address: string): boolean {
  const groups = parseIpv6(address);
  if (groups?.length !== 8) {
    return true;
  }

  const allZero = groups.every((group) => group === 0);
  const loopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  if (allZero || loopback) {
    return true;
  }

  const ipv4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  const ipv4Compatible = groups.slice(0, 6).every((group) => group === 0);
  if (ipv4Mapped || ipv4Compatible) {
    return isBlockedIpv4(ipv4FromLow32(numberAt(groups, 6), numberAt(groups, 7)));
  }

  const sixToFour =
    groups[0] === 0x2002 && isBlockedIpv4(ipv4FromLow32(numberAt(groups, 1), numberAt(groups, 2)));
  const isatap =
    groups[4] === 0 &&
    groups[5] === 0x5efe &&
    isBlockedIpv4(ipv4FromLow32(numberAt(groups, 6), numberAt(groups, 7)));
  const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b;
  const localNat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups[2] === 1;
  const discardOnly = groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0;
  const ietfProtocolAssignments = groups[0] === 0x2001 && numberAt(groups, 1) < 0x0200;
  const uniqueLocal = (numberAt(groups, 0) & 0xfe00) === 0xfc00;
  const linkLocal = (numberAt(groups, 0) & 0xffc0) === 0xfe80;
  const multicast = (numberAt(groups, 0) & 0xff00) === 0xff00;
  const documentation = groups[0] === 0x2001 && groups[1] === 0x0db8;
  return (
    sixToFour ||
    isatap ||
    nat64 ||
    localNat64 ||
    discardOnly ||
    ietfProtocolAssignments ||
    uniqueLocal ||
    linkLocal ||
    multicast ||
    documentation
  );
}

export function isBlockedWebAddress(address: string): boolean {
  const family = isIP(address.replace(/^\[|\]$/g, ""));
  if (family === 4) {
    return isBlockedIpv4(address);
  }
  if (family === 6) {
    return isBlockedIpv6(address);
  }
  return true;
}

export function validateWebUrl(rawUrl: string, base?: URL): URL {
  let url: URL;
  try {
    url = base ? new URL(rawUrl, base) : new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL for web_fetch");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("web_fetch only allows http:// and https:// URLs");
  }
  if (url.username || url.password) {
    throw new Error("web_fetch does not allow credentials in URLs");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error(`web_fetch blocked local hostname: ${hostname}`);
  }
  if (isIP(hostname.replace(/^\[|\]$/g, "")) && isBlockedWebAddress(hostname)) {
    throw new Error(`web_fetch blocked non-public IP address: ${hostname}`);
  }
  return url;
}

function blockedAddressError(address: string): NodeJS.ErrnoException {
  const error = new Error(`web_fetch blocked non-public resolved address: ${address}`);
  error.name = "BlockedWebAddress";
  return error as NodeJS.ErrnoException;
}

export function validatingWebFetchLookup(
  hostname: string,
  options: Parameters<Lookup>[1],
  callback: Parameters<Lookup>[2],
): void {
  const literal = hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(literal);
  if (literalFamily) {
    if (isBlockedWebAddress(literal)) {
      callback(blockedAddressError(literal), "");
      return;
    }
    callback(null, literal, literalFamily);
    return;
  }

  dnsLookup(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
    if (error) {
      callback(error, "");
      return;
    }
    if (!addresses.length) {
      callback(new Error(`web_fetch could not resolve host: ${hostname}`), "");
      return;
    }
    const blocked = addresses.find(({ address }) => isBlockedWebAddress(address));
    if (blocked) {
      callback(blockedAddressError(blocked.address), "");
      return;
    }
    if (options.all) {
      callback(null, addresses);
      return;
    }
    const first = addresses[0];
    if (!first) {
      callback(new Error(`web_fetch could not resolve host: ${hostname}`), "");
      return;
    }
    callback(null, first.address, first.family);
  });
}

function requestWebPage(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  lookup: Lookup,
): Promise<WebFetchTransportResponse> {
  return new Promise((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    const request = get(
      url,
      {
        agent: false,
        headers,
        lookup,
        signal,
      },
      (response) => {
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          stream: response,
        });
      },
    );
    request.on("error", reject);
  });
}

function headerValue(headers: Record<string, HeaderValue>, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function decodedStream(stream: Readable, contentEncoding: string | undefined): Readable {
  const encoding = contentEncoding?.split(";")[0]?.trim().toLowerCase();
  if (encoding === "gzip") {
    return stream.pipe(createGunzip());
  }
  if (encoding === "deflate") {
    return stream.pipe(createInflate());
  }
  if (encoding === "br") {
    return stream.pipe(createBrotliDecompress());
  }
  return stream;
}

/**
 * Read at most `limit` decoded bytes with strict one-chunk-ahead backpressure:
 * async iteration pulls exactly one chunk at a time, so a synchronous or
 * adversarial source can never push the whole body into memory before the cap
 * is enforced. Bytes consumed stay within limit + one chunk.
 */
const CALLER_ABORT_MESSAGE = "web_fetch aborted by caller";
const TIMEOUT_MESSAGE = "web_fetch timed out while reading the response body";

function abortError(callerSignal: AbortSignal | undefined, timeoutSignal: AbortSignal): Error {
  if (callerSignal?.aborted) {
    return new Error(CALLER_ABORT_MESSAGE);
  }
  return new Error(TIMEOUT_MESSAGE);
}

async function readCapped(
  stream: Readable,
  source: Readable,
  limit: number,
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
): Promise<{ buffer: Buffer; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  const combined = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;

  // `.pipe()` never forwards source errors into the decoder, so an error on the
  // raw response (connection reset, aborted request) would otherwise crash the
  // process or hang the iteration; re-destroy the decoded stream with it.
  const onSourceError = (error: Error) => {
    if (stream !== source) {
      stream.destroy(error);
    }
  };
  source.on("error", onSourceError);

  const onAbort = () => {
    stream.destroy();
    source.destroy();
  };
  if (combined.aborted) {
    stream.destroy();
    source.destroy();
    source.off("error", onSourceError);
    throw abortError(callerSignal, timeoutSignal);
  }
  combined.addEventListener("abort", onAbort, { once: true });

  try {
    for await (const chunk of stream) {
      if (combined.aborted) {
        throw abortError(callerSignal, timeoutSignal);
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      const remaining = limit - size;
      if (buffer.length > remaining) {
        if (remaining > 0) {
          chunks.push(buffer.subarray(0, remaining));
        }
        truncated = true;
        stream.destroy();
        source.destroy();
        break;
      }
      chunks.push(buffer);
      size += buffer.length;
    }
  } catch (error) {
    source.destroy();
    if (combined.aborted) {
      throw abortError(callerSignal, timeoutSignal);
    }
    throw error;
  } finally {
    combined.removeEventListener("abort", onAbort);
    source.off("error", onSourceError);
  }

  if (combined.aborted) {
    throw abortError(callerSignal, timeoutSignal);
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

export function webFetchRedirectTarget(
  statusCode: number | undefined,
  location: string | undefined,
  currentUrl: URL,
  redirectCount: number,
): URL | undefined {
  if (!statusCode || ![301, 302, 303, 307, 308].includes(statusCode) || !location) {
    return undefined;
  }
  if (redirectCount === MAX_REDIRECTS) {
    throw new Error(`web_fetch exceeded ${MAX_REDIRECTS} redirects`);
  }
  return validateWebUrl(location, currentUrl);
}

function redirectLocation(statusCode: number | undefined, headers: Record<string, HeaderValue>) {
  if (!statusCode || ![301, 302, 303, 307, 308].includes(statusCode)) {
    return undefined;
  }
  return headerValue(headers, "location");
}

/** Fetch a page and convert it into something a model can actually read. */
export async function fetchWeb(
  url: string,
  format: WebFetchFormat = "markdown",
  timeoutMs?: number,
  dependencies: WebFetchDependencies = {},
): Promise<WebFetchResult> {
  let currentUrl = validateWebUrl(url);
  const timeout = Math.min(timeoutMs ?? FETCH_DEFAULT_TIMEOUT_MS, FETCH_MAX_TIMEOUT_MS);
  const timeoutSignal = AbortSignal.timeout(timeout);
  const callerSignal = dependencies.signal;
  const signal = callerSignal ? AbortSignal.any([timeoutSignal, callerSignal]) : timeoutSignal;
  const lookup = dependencies.lookup ?? validatingWebFetchLookup;
  const transport = dependencies.transport ?? requestWebPage;
  const requestHeaders = {
    "User-Agent": BROWSER_USER_AGENT,
    Accept:
      "text/markdown;q=1.0, text/html;q=0.9, application/xhtml+xml;q=0.8, text/plain;q=0.7, */*;q=0.5",
    "Accept-Language": buildAcceptLanguageHeader(),
    "Accept-Encoding": "gzip, deflate, br",
  };

  let response: WebFetchTransportResponse | undefined;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    response = await transport(currentUrl, requestHeaders, signal, lookup);
    const location = redirectLocation(response.statusCode, response.headers);
    if (!location) {
      break;
    }
    response.stream.destroy();
    const target = webFetchRedirectTarget(response.statusCode, location, currentUrl, redirects);
    if (!target) {
      break;
    }
    currentUrl = target;
  }

  if (!response) {
    throw new Error(`web_fetch produced no response for ${url}`);
  }
  if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
    response.stream.destroy();
    throw new Error(`Fetch failed with HTTP ${response.statusCode} for ${url}`);
  }

  const contentType = headerValue(response.headers, "content-type") ?? "";
  const decoded = decodedStream(response.stream, headerValue(response.headers, "content-encoding"));
  const { buffer, truncated } = await readCapped(
    decoded,
    response.stream,
    FETCH_MAX_BYTES,
    callerSignal,
    timeoutSignal,
  );
  const body = buffer.toString("utf8");
  const isHtml = /text\/html|application\/xhtml/i.test(contentType);

  let content = body;
  if (isHtml && format === "markdown") {
    content = htmlToMarkdown(body);
  } else if (isHtml && format === "text") {
    content = htmlToText(body);
  }

  return {
    url,
    title: isHtml ? extractHtmlTitle(body) : undefined,
    contentType,
    content,
    truncated,
  };
}
