import catalog from "./cdp-method-catalog.json";

/**
 * Exact-method CDP admission catalog audited against the pinned Chromium build
 * packaged by `stage-bundle-bin.mjs`. Presence here only means the method is
 * within the per-page automation boundary; anything absent fails closed.
 *
 * `Input.dispatchDragEvent` is deliberately absent until the params-aware
 * decision input lands: omission denies both file-carrying and ordinary drags,
 * which is stricter than the SEC-03 P1 minimum rather than a bypass.
 */
export const CDP_METHOD_CATALOG_AUDITED_CHROMIUM = catalog.auditedChromium;
export const CDP_METHOD_CATALOG = new Set<string>(catalog.methods);
