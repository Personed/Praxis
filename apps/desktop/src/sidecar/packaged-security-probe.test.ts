import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { evaluatePackagedCsp } from "./packaged-security-probe";

const policy =
  "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; frame-src modus-game://home 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function html(content = policy): string {
  return `<meta http-equiv="Content-Security-Policy" content="${content}" />`;
}

describe("packaged security probe CSP evaluation", () => {
  it("accepts the explicit compatible packaged renderer policy", () => {
    expect(evaluatePackagedCsp(html())).toMatchObject({
      present: true,
      valid: true,
      missingDirectives: [],
      unexpectedDirectives: [],
      mismatchedDirectives: [],
    });
  });

  it("matches the renderer policy that will be packaged", () => {
    const rendererHtml = readFileSync(join(__dirname, "../renderer/index.html"), "utf8");
    expect(evaluatePackagedCsp(rendererHtml).valid).toBe(true);
  });

  it("fails closed when the packaged policy is absent", () => {
    const result = evaluatePackagedCsp("<html></html>");
    expect(result.present).toBe(false);
    expect(result.valid).toBe(false);
  });

  it("fails closed on weakened, missing or unexpected directives", () => {
    expect(
      evaluatePackagedCsp(html(policy.replace("frame-ancestors 'none'", "frame-ancestors *")))
        .valid,
    ).toBe(false);
    expect(evaluatePackagedCsp(html(policy.replace("; form-action 'none'", ""))).valid).toBe(false);
    expect(evaluatePackagedCsp(html(`${policy}; script-src-elem 'unsafe-inline'`)).valid).toBe(
      false,
    );
  });

  it("fails closed when a directive is duplicated", () => {
    const duplicated = policy.replace(
      "script-src 'self' 'unsafe-eval'",
      "script-src 'self'; script-src 'self' 'unsafe-eval'",
    );
    const result = evaluatePackagedCsp(html(duplicated));
    expect(result.valid).toBe(false);
    expect(result.duplicateDirectives).toContain("script-src");
  });
});
