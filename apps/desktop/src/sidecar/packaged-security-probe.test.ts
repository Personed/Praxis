import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { evaluatePackagedCsp, summarizeSecurityRuntimeEvents } from "./packaged-security-probe";

const policy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; frame-src 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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
      "script-src 'self'",
      "script-src 'self'; script-src 'self' 'unsafe-eval'",
    );
    const result = evaluatePackagedCsp(html(duplicated));
    expect(result.valid).toBe(false);
    expect(result.duplicateDirectives).toContain("script-src");
  });
});

describe("packaged security runtime evidence", () => {
  const cspEvents = (value = policy) => [
    { type: "csp-effective", details: { present: true, policy: value } },
  ];
  it("summarizes a complete non-vacuous renderer/websocket measurement", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(),
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "probe-complete", details: { reason: "renderer-and-sidecar" } },
      ],
      { enabled: true, variant: "baseline", eventsPathPresent: true },
    );
    expect(summary).toMatchObject({
      rendererBoot: true,
      sidecarWebSocketOpen: true,
      probeComplete: true,
      measurementComplete: true,
      requiredSignalsMissing: [],
    });
  });

  it("treats controlled negative renderer/websocket outcomes as complete measurements", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(),
        { type: "renderer-boot-timeout" },
        { type: "sidecar-websocket-error" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-unsafe-eval", eventsPathPresent: true },
    );
    expect(summary).toMatchObject({
      rendererBoot: false,
      rendererMeasured: true,
      sidecarWebSocketOpen: false,
      sidecarWebSocketMeasured: true,
      measurementComplete: true,
      requiredSignalsMissing: [],
    });
  });

  it("fails closed when any required runtime signal is absent", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(),
        { type: "renderer-boot" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-unsafe-eval", eventsPathPresent: true },
    );
    expect(summary.measurementComplete).toBe(false);
    expect(summary.requiredSignalsMissing).toEqual(["sidecar-websocket-outcome"]);
  });
  it("rejects residual localhost wildcards even in the no-localhost variant", () => {
    const wildcardMain = policy.replace("ws://127.0.0.1:*", "ws://localhost:* ws://127.0.0.1:*");
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        { type: "csp-effective", details: { present: true, policy: wildcardMain } },
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-localhost-wildcard", eventsPathPresent: true },
    );
    expect(summary.variantApplied).toBe(false);
    expect(summary.requiredSignalsMissing).toContain("csp-variant-application");
  });

  it.each([
    "baseline",
    "no-unsafe-eval",
    "no-localhost-wildcard",
  ])("rejects an effective policy with dynamic script evaluation in %s", (variant) => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(policy.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")),
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant, eventsPathPresent: true },
    );
    expect(summary.variantApplied).toBe(false);
    expect(summary.requiredSignalsMissing).toContain("csp-variant-application");
  });
});
