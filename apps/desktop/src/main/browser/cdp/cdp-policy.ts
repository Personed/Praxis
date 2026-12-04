import { isNavigableUrl } from "../security";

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

import { CDP_METHOD_CATALOG } from "./cdp-method-catalog";

/**
 * Exact-method admission boundary. Domains are intentionally not enough:
 * unknown, future, or uncatalogued methods inside an otherwise benign domain
 * fail closed before reaching the WebContents.
 */
export function assertCdpMethodAllowed(method: string): void {
  if (!CDP_METHOD_CATALOG.has(method)) {
    throw new Error(
      `CDP method ${method} is not allowed: it is outside the per-page automation contract.`,
    );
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
  if (!isNavigableUrl(url)) {
    throw new Error(
      `Navigating to ${url || "(missing url)"} is not allowed by the browser policy.`,
    );
  }
}

/** Validate one agent CDP call before it is sent. */
export function assertCdpCommandAllowed(method: string, params: Record<string, unknown>): void {
  assertCdpMethodAllowed(method);
  assertCdpNavigationAllowed(method, params);
}

const READ_ONLY_VERBS = /^(get|query|queryAll|resolve|collect|capture|describe|snapshot|is)/;

/** True when the method only reads page state (classification boundary). */
export function cdpMethodIsReadOnly(method: string): boolean {
  const verb = method.split(".")[1] ?? "";
  return READ_ONLY_VERBS.test(verb);
}
