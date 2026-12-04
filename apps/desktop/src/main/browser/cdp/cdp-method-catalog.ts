import catalog from "./cdp-method-catalog.json";

/**
 * Exact-method CDP admission catalog audited against the pinned Chromium build
 * packaged by `stage-bundle-bin.mjs`. Presence here only means the method is
 * within the per-page automation boundary; anything absent fails closed.
 *
 * Security classification is catalogued per exact method. Lexical verb matching
 * is not a security source: `readOnlyUx` consumers may format or explain risk,
 * but admission and approval must use this metadata.
 *
 * `Input.dispatchDragEvent` is deliberately absent until the params-aware
 * decision input lands: omission denies both file-carrying and ordinary drags,
 * which is stricter than the SEC-03 P1 minimum rather than a bypass.
 */
export const CDP_METHOD_CATALOG_AUDITED_CHROMIUM = catalog.auditedChromium;
export const CDP_METHOD_CATALOG = new Set<string>(catalog.methods);

export type CdpCatalogImpacts = {
  filesystem: boolean;
  credentials: boolean;
  network: boolean;
  persistence: boolean;
  downloads: boolean;
  targets: boolean;
};

export type CdpMethodSecurityClassification = {
  mutability: "read" | "write" | "execute" | "navigate" | "input";
  sensitivity: string;
  impacts: CdpCatalogImpacts;
  approval: {
    required: boolean;
    payloadMode: "none" | "method" | "exact";
  };
  allowReason: string;
};

const CLASSIFICATIONS = new Map<string, CdpMethodSecurityClassification>(
  Object.entries(catalog.classifications) as [string, CdpMethodSecurityClassification][],
);

export function cdpCatalogClassification(
  method: string,
): CdpMethodSecurityClassification | undefined {
  return CLASSIFICATIONS.get(method);
}

export function cdpMethodRequiresApproval(method: string): boolean {
  // Missing metadata is never a safe default: exact methods are admitted only
  // when catalogued, and uncatalogued input conservatively requires approval.
  return cdpCatalogClassification(method)?.approval.required ?? true;
}

/** UX-only read hint derived from catalogued mutability, never lexical security. */
export function cdpCatalogReadOnlyUx(method: string): boolean {
  return cdpCatalogClassification(method)?.mutability === "read";
}
