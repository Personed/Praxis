import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import fixture from "../../../../../../crates/modus-browser-core/tests/fixtures/cdp-policy.json";
import { CDP_METHOD_CATALOG, CDP_METHOD_CATALOG_AUDITED_CHROMIUM } from "./cdp-method-catalog";
import catalog from "./cdp-method-catalog.json";
import { assertCdpCommandAllowed, cdpMethodIsReadOnly } from "./cdp-policy";

describe("SEC-03 CDP policy Rust parity vectors", () => {
  it("matches the committed positive and negative decisions", () => {
    for (const testCase of fixture.cases) {
      let allowed = true;
      try {
        assertCdpCommandAllowed(testCase.method, testCase.url ? { url: testCase.url } : {});
      } catch {
        allowed = false;
      }
      expect(allowed, testCase.name).toBe(testCase.allowed);
      expect(cdpMethodIsReadOnly(testCase.method), testCase.name).toBe(testCase.readOnly);
    }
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
