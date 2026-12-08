import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { evaluatePackagedCsp, summarizeSecurityRuntimeEvents } from "./packaged-security-probe";

const policy =
  "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; frame-src modus-game://home 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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

describe("packaged security runtime evidence", () => {
  const mainCsp =
    "script-src 'self' 'unsafe-eval'; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*";
  const doomCsp = "script-src 'self' 'unsafe-eval'; connect-src 'self'";
  const cspEvents = (variant = "baseline") => {
    const withoutEval = (value: string) => value.replace(" 'unsafe-eval'", "");
    const rewrite = (value: string) => {
      if (variant === "no-unsafe-eval") return withoutEval(value);
      return value;
    };
    return [
      { type: "csp-effective", details: { present: true, policy: rewrite(mainCsp) } },
      { type: "doom-csp-effective", details: { present: true, policy: rewrite(doomCsp) } },
    ];
  };
  it("summarizes a complete non-vacuous renderer/websocket/Doom measurement", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(),
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "doom-support", details: { offscreenCanvas: true, jspi: true } },
        { type: "doom-game-ready", details: { source: "worker" } },
        { type: "probe-complete", details: { reason: "doom-game-ready" } },
      ],
      { enabled: true, variant: "baseline", eventsPathPresent: true },
    );
    expect(summary).toMatchObject({
      rendererBoot: true,
      sidecarWebSocketOpen: true,
      doomGameReady: true,
      doomTerminalState: "doom-game-ready",
      probeComplete: true,
      measurementComplete: true,
      requiredSignalsMissing: [],
    });
  });

  it("treats controlled negative renderer/websocket/Doom outcomes as complete measurements", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents("no-unsafe-eval"),
        { type: "renderer-boot-timeout" },
        { type: "sidecar-websocket-error" },
        { type: "doom-error" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-unsafe-eval", eventsPathPresent: true },
    );
    expect(summary).toMatchObject({
      rendererBoot: false,
      rendererMeasured: true,
      sidecarWebSocketOpen: false,
      sidecarWebSocketMeasured: true,
      doomTerminalState: "doom-error",
      measurementComplete: true,
      requiredSignalsMissing: [],
    });
  });

  it("fails closed when any required runtime signal is absent", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents("no-unsafe-eval"),
        { type: "renderer-boot" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-unsafe-eval", eventsPathPresent: true },
    );
    expect(summary.measurementComplete).toBe(false);
    expect(summary.requiredSignalsMissing).toEqual(["sidecar-websocket-outcome", "doom-terminal"]);
  });
  it("rejects residual localhost wildcards even in the no-localhost variant", () => {
    const wildcardMain =
      "script-src 'self' 'unsafe-eval'; connect-src 'self' http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*";
    const wildcardDoom = "script-src 'self' 'unsafe-eval'; connect-src 'self' ws://localhost:*";
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        { type: "csp-effective", details: { present: true, policy: wildcardMain } },
        { type: "doom-csp-effective", details: { present: true, policy: wildcardDoom } },
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "doom-game-ready" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-localhost-wildcard", eventsPathPresent: true },
    );
    expect(summary.variantApplied).toBe(false);
    expect(summary.requiredSignalsMissing).toContain("csp-variant-application");
  });

  it("fails closed when the effective CSP does not prove the requested variant", () => {
    const summary = summarizeSecurityRuntimeEvents(
      [
        { type: "probe-init" },
        ...cspEvents(),
        { type: "renderer-boot" },
        { type: "sidecar-websocket-open" },
        { type: "doom-error" },
        { type: "probe-complete" },
      ],
      { enabled: true, variant: "no-unsafe-eval", eventsPathPresent: true },
    );
    expect(summary.variantApplied).toBe(false);
    expect(summary.requiredSignalsMissing).toContain("csp-variant-application");
  });
});
