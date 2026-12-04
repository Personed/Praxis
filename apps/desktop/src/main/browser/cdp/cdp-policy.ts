/**
 * Fail-closed policy for agent-sent raw CDP commands.
 *
 * `browser_cdp` exists so the agent can drive a page with the full automation
 * surface (input, DOM, evaluation, navigation). That power stops at the page:
 * anything that escapes the target tab — browser-wide cookie/storage access,
 * target manipulation, request interception, protocol debugging — is not part
 * of the contract and is rejected before the command reaches the WebContents.
 * Unknown domains and methods fail closed: the allowlist below is the entire
 * contract, and extending it is a deliberate review decision.
 */

import { CDP_METHOD_CATALOG, CDP_METHOD_CATALOG_AUDITED_CHROMIUM } from "./cdp-method-catalog";

export class CdpPolicyError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CdpPolicyError";
  }
}

/**
 * Exact-method admission boundary. Domains are intentionally not enough:
 * unknown, future, or uncatalogued methods inside an otherwise benign domain
 * fail closed before reaching the WebContents.
 */
export function assertCdpMethodAllowed(method: string): void {
  if (!method.includes(".") || method.split(".")[1] === "") {
    throw new CdpPolicyError("malformed-method", `CDP method ${method} is malformed.`);
  }
  if (!CDP_METHOD_CATALOG.has(method)) {
    throw new CdpPolicyError(
      "method-outside-exact-catalog",
      `CDP method ${method} is not allowed: it is outside the per-page automation contract.`,
    );
  }
}

/** Parser-based CDP navigation validation: http(s), or exactly `about:blank`. */
export function isCdpNavigationUrlAllowed(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return true;
    }
    return parsed.protocol === "about:" && parsed.href === "about:blank";
  } catch {
    return false;
  }
}

/**
 * Navigation through raw CDP bypasses the address-bar normalization path, so
 * the scheme allowlist is re-applied here: `file:`, `javascript:`, `data:`,
 * `chrome:` and friends never reach the WebContents through the agent tool.
 */
export function assertCdpNavigationAllowed(method: string, params: Record<string, unknown>): void {
  if (method !== "Page.navigate") {
    return;
  }
  const url = typeof params.url === "string" ? params.url : "";
  if (!url) {
    throw new CdpPolicyError(
      "missing-navigation-url",
      "Navigating to a missing url is not allowed.",
    );
  }
  if (!isCdpNavigationUrlAllowed(url)) {
    throw new CdpPolicyError(
      "navigation-url-outside-browser-policy",
      `Navigating to ${url} is not allowed by the browser policy.`,
    );
  }
}

/** Validate one agent CDP call before it is sent. */
export function assertCdpCommandAllowed(method: string, params: Record<string, unknown>): void {
  assertCdpMethodAllowed(method);
  assertCdpNavigationAllowed(method, params);
}

/** The exact-method catalog is only valid for the audited runtime revision. */
export function assertCdpProtocolVersionAllowed(chromiumVersion: string): void {
  if (chromiumVersion !== CDP_METHOD_CATALOG_AUDITED_CHROMIUM) {
    throw new CdpPolicyError(
      "protocol-version-mismatch",
      `CDP protocol Chromium ${chromiumVersion || "(unknown)"} does not match audited runtime ${CDP_METHOD_CATALOG_AUDITED_CHROMIUM}.`,
    );
  }
}

/** Transport-boundary admission: audited runtime plus exact method plus URL policy. */
export function assertCdpTransportCommandAllowed(
  method: string,
  params: Record<string, unknown>,
  chromiumVersion: string,
): void {
  assertCdpProtocolVersionAllowed(chromiumVersion);
  assertCdpCommandAllowed(method, params);
}

const READ_ONLY_VERBS = /^(get|query|queryAll|resolve|collect|capture|describe|snapshot|is)/;

/** UX-only hint used while the multidimensional security catalog is Fatia F. */
export function cdpMethodIsReadOnly(method: string): boolean {
  const verb = method.split(".")[1] ?? "";
  return READ_ONLY_VERBS.test(verb);
}
