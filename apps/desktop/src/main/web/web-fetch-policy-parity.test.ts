import { describe, expect, it } from "vitest";
import fixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/web-fetch-policy.json";
import { validateWebUrl, webFetchRedirectTarget } from "./web-service";

describe("SEC-07 web_fetch policy Rust parity vectors", () => {
  it("matches committed URL decisions", () => {
    for (const testCase of fixture.urls) {
      let allowed = true;
      try {
        validateWebUrl(testCase.input, testCase.base ? new URL(testCase.base) : undefined);
      } catch {
        allowed = false;
      }
      expect(allowed, testCase.name).toBe(testCase.allowed);
    }
  });

  it("matches committed redirect decisions", () => {
    for (const testCase of fixture.redirects) {
      let action = "deny";
      let url: string | null = null;
      try {
        const target = webFetchRedirectTarget(
          testCase.status,
          testCase.location ?? undefined,
          new URL(testCase.current),
          testCase.count,
        );
        if (target) {
          action = "follow";
          url = target.toString();
        } else {
          action = "notRedirect";
        }
      } catch {
        action = "deny";
      }
      expect(action, testCase.name).toBe(testCase.action);
      expect(url, testCase.name).toBe(testCase.url);
    }
  });
});
