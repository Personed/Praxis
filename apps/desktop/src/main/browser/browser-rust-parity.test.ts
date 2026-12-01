import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-browser-core/tests/fixtures/browser-pure-cases.json";
import { buildAcceptLanguageHeader, googleSearchUrl, normalizeLocaleTag } from "./browser-locale";
import { browserRecentKey, browserRecentWrite } from "./browser-recents-store";
import { isNavigableUrl, normalizeBrowserUrlForLocale, workspacePartition } from "./security";

describe("browser Rust parity fixtures", () => {
  it("matches pure locale/security/recents behavior", () => {
    for (const c of cases.locale) expect(normalizeLocaleTag(c.input)).toBe(c.output);
    for (const c of cases.acceptLanguage) expect(buildAcceptLanguageHeader(c.input)).toBe(c.output);
    for (const c of cases.googleSearch) expect(googleSearchUrl(c.query, c.locale)).toBe(c.output);
    for (const c of cases.workspacePartition) expect(workspacePartition(c.input)).toBe(c.output);
    for (const c of cases.navigable) expect(isNavigableUrl(c.input)).toBe(c.output);
    for (const c of cases.normalizeUrl) {
      expect(normalizeBrowserUrlForLocale(c.input, c.locale)).toBe(c.output);
    }
    for (const c of cases.recentKey) expect(browserRecentKey(c.input) ?? null).toBe(c.output);
    for (const c of cases.recentWrite) {
      const actual = browserRecentWrite(c.input as never) ?? null;
      expect(actual).toEqual(c.output);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(c.output));
    }
  });
});
