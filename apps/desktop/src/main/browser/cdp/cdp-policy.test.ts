import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import fixture from "../../../../../../crates/modus-browser-core/tests/fixtures/cdp-policy.json";
import urlCanonicalizationFixture from "../../../../../../crates/modus-browser-core/tests/fixtures/cdp-url-canonicalization.json";
import {
  CDP_METHOD_CATALOG,
  CDP_METHOD_CATALOG_AUDITED_CHROMIUM,
  cdpCatalogClassification,
} from "./cdp-method-catalog";
import catalog from "./cdp-method-catalog.json";
import { assertCdpCommandAllowed, cdpMethodIsReadOnly } from "./cdp-policy";

describe("SEC-03 CDP policy Rust parity vectors", () => {
  it("matches the committed positive and negative decisions", () => {
    for (const testCase of fixture.cases) {
      let allowed = true;
      let reason = "within-page-automation-contract";
      try {
        assertCdpCommandAllowed(testCase.method, testCase.url ? { url: testCase.url } : {});
      } catch (error) {
        allowed = false;
        reason =
          error instanceof Error && "reason" in error && typeof error.reason === "string"
            ? error.reason
            : "unexpected-error";
      }
      expect(allowed, testCase.name).toBe(testCase.allowed);
      expect(reason, testCase.name).toBe(testCase.reason);
      expect(cdpMethodIsReadOnly(testCase.method), testCase.name).toBe(testCase.readOnly);
    }

    for (const method of catalog.methods) {
      expect(
        fixture.cases.some((testCase) => testCase.method === method && testCase.allowed),
        `differential coverage for ${method}`,
      ).toBe(true);
    }
  });

  it("catalogues multidimensional security classification for every exact method", () => {
    expect(catalog.classifications).toBeDefined();
    for (const method of catalog.methods) {
      const classification = cdpCatalogClassification(method);
      expect(classification, method).toBeDefined();
      expect(classification?.allowReason, method).toBe("within-page-automation-contract");
      expect(["read", "write", "execute", "navigate", "input"], method).toContain(
        classification?.mutability,
      );
      expect(["none", "method", "exact"], method).toContain(classification?.approval.payloadMode);
      if (classification?.approval.required) {
        expect(classification.approval.payloadMode, method).not.toBe("none");
      } else {
        expect(classification?.approval.payloadMode, method).toBe("none");
      }
      expect(classification?.impacts, method).toEqual(
        expect.objectContaining({
          filesystem: expect.any(Boolean),
          credentials: expect.any(Boolean),
          network: expect.any(Boolean),
          persistence: expect.any(Boolean),
          downloads: expect.any(Boolean),
          targets: expect.any(Boolean),
        }),
      );
    }
    expect(cdpCatalogClassification("Runtime.evaluate")).toEqual(
      expect.objectContaining({
        mutability: "execute",
        approval: { required: true, payloadMode: "exact" },
      }),
    );
    expect(cdpCatalogClassification("DOM.getDocument")?.approval.required).toBe(false);
    expect(cdpCatalogClassification("Network.getResponseBody")).toBeUndefined();
  });

  it("canonicalizes the shared non-vacuous URL fixture with the TypeScript parser", () => {
    for (const testCase of urlCanonicalizationFixture.cases) {
      expect(testCase.raw, testCase.name).not.toBe(testCase.canonical);
      expect(new URL(testCase.raw).href, testCase.name).toBe(testCase.canonical);
    }
  });

  it("wires the production transport boundary to the Rust decision bridge", () => {
    const sessionSource = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
    expect(sessionSource).toContain('await import("./cdp-policy-reverse")');
    expect(sessionSource).toContain("decideCdpInputWithRust");
    expect(sessionSource).not.toContain("assertCdpTransportCommandAllowed");

    const bridgeSource = readFileSync(new URL("./cdp-policy-reverse.ts", import.meta.url), "utf8");
    expect(bridgeSource).toContain('"cdp_policy.decide"');
    expect(bridgeSource).toContain("CdpRustDecisionUnavailableError");
  });

  it("pins the catalog to the packaged Chromium version used by the bundler", () => {
    expect(CDP_METHOD_CATALOG_AUDITED_CHROMIUM).toBe("158.0.8127.107");
    expect(catalog.auditedChromium).toBe(CDP_METHOD_CATALOG_AUDITED_CHROMIUM);
    const runtime = JSON.parse(
      readFileSync(
        new URL("../../../../../../apps/desktop/scripts/chromium-runtime.json", import.meta.url),
        "utf8",
      ),
    );
    expect(runtime.version).toBe(CDP_METHOD_CATALOG_AUDITED_CHROMIUM);
    expect(CDP_METHOD_CATALOG.size).toBe(catalog.methods.length);

    const bundler = readFileSync(
      new URL("../../../../../../apps/desktop/scripts/stage-bundle-bin.mjs", import.meta.url),
      "utf8",
    );
    expect(bundler).toContain("chromium-runtime.json");
    expect(bundler).toContain("runtimePin.version");
    expect(bundler).toContain('writeFileSync(join(OUT, "chrome-headless-shell", "VERSION")');

    const rust = readFileSync(
      new URL("../../../../../../crates/modus-browser-core/src/cdp_policy.rs", import.meta.url),
      "utf8",
    );
    expect(rust).toContain(
      'include_str!("../../../apps/desktop/src/main/browser/cdp/cdp-method-catalog.json")',
    );
  });
});
