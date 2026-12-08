import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(
  readFileSync(`${import.meta.dirname}/../../../../src-tauri/tauri.conf.json`, "utf8"),
) as {
  build: { devUrl?: unknown };
  app: { security: { csp?: unknown } };
};
const indexHtml = readFileSync(`${import.meta.dirname}/../../index.html`, "utf8");
const doomHtml = readFileSync(`${import.meta.dirname}/../../doom.html`, "utf8");

describe("Tauri renderer CSP", () => {
  it("is explicit in the production Tauri config and matches the renderer policy", () => {
    const csp = config.app.security.csp;
    expect(typeof csp).toBe("string");
    expect(indexHtml).toContain(`content="${csp}"`);
  });

  it("keeps scripts self-hosted while preserving the Doom WASM eval exception", () => {
    const csp = String(config.app.security.csp);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'unsafe-eval'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toMatch(/script-src[^;]*https?:/);
  });

  it("fails closed for embeddable, form, object, and base-url escape paths", () => {
    const csp = String(config.app.security.csp);
    for (const directive of [
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
  });

  it("loads the first-frame bootstrap through a relative self-hosted script", () => {
    expect(indexHtml).toContain('<script src="./startup.js"></script>');
    expect(indexHtml).not.toMatch(/<script>\s*try \{/);
  });

  it("uses 127.0.0.1 for the development renderer so HMR does not need localhost wildcard CSP", () => {
    expect(config).toMatchObject({ build: { devUrl: "http://127.0.0.1:5173" } });
  });

  it("does not ship localhost wildcard connect sources in either renderer document", () => {
    for (const html of [indexHtml, doomHtml]) {
      expect(html).not.toContain("http://localhost:*");
      expect(html).not.toContain("ws://localhost:*");
    }
  });

  it("limits network connections to the app shell and loopback sidecar", () => {
    const csp = String(config.app.security.csp);
    expect(csp).toContain(
      "connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*",
    );
    expect(csp).not.toMatch(/connect-src[^;]*https:/);
    expect(csp).not.toMatch(/connect-src[^;]*http:\/\/(?!ipc\.localhost|127\.0\.0\.1)/);
  });
});
