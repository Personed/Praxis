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

/** Domains the agent may use, scoped to the attached page target. */
const ALLOWED_DOMAINS = new Set([
  "Accessibility",
  "Animation",
  "Console",
  "CSS",
  "DOM",
  "DOMSnapshot",
  "Emulation",
  "Input",
  "Log",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "Profiler",
  "Runtime",
]);

/**
 * Credential and cross-origin access hiding inside otherwise-allowed domains.
 * `Network.getCookies`/`getAllCookies` return HttpOnly session cookies for
 * authenticated sites — the exact secret material the per-workspace session
 * partition exists to protect — and the setters/clearers tamper with it.
 */
const BLOCKED_METHODS = new Set([
  "Network.getAllCookies",
  "Network.getCookies",
  "Network.setCookie",
  "Network.setCookies",
  "Network.clearBrowserCookies",
]);

/**
 * Method verbs that only read page state. Everything else — navigate,
 * evaluate, dispatch, set, add, remove, enable, intercept — can mutate the
 * page or the browser and keeps the dangerous classification.
 */
const READ_ONLY_VERBS = /^(get|query|queryAll|resolve|collect|capture|describe|snapshot|is)/;

export function assertCdpMethodAllowed(method: string): void {
  const domain = method.split(".")[0];
  if (!domain || !ALLOWED_DOMAINS.has(domain) || BLOCKED_METHODS.has(method)) {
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

/** True when the method only reads page state (classification boundary). */
export function cdpMethodIsReadOnly(method: string): boolean {
  const verb = method.split(".")[1] ?? "";
  return READ_ONLY_VERBS.test(verb);
}
