import { describe, expect, it } from "vitest";
import fixture from "../../../../../../crates/modus-browser-core/tests/fixtures/cdp-policy.json";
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
});
