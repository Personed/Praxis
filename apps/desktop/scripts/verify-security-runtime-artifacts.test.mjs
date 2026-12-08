import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

const gate = new URL("./verify-security-runtime-artifacts.mjs", import.meta.url).pathname;
const variants = ["baseline", "no-unsafe-eval", "no-localhost-wildcard"];
const fixtureSha = "0123456789abcdef0123456789abcdef01234567";

const mainCsp =
  "script-src 'self' 'unsafe-eval'; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*";
const doomCsp = "script-src 'self' 'unsafe-eval'; connect-src 'self'";

function rewriteCsp(value, variant) {
  if (variant === "no-unsafe-eval") return value.replace(" 'unsafe-eval'", "");
  return value;
}

function writeFixture({ omitDoomTerminal = false, negativeLocalhostWebsocket = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "security-runtime-artifacts-"));
  mkdirSync(join(dir, "nested"), { recursive: true });
  writeFileSync(
    join(dir, "security-probe-provenance.json"),
    JSON.stringify({ schemaVersion: 1, sourceSha: fixtureSha }),
  );
  for (const variant of variants) {
    const label = `runtime-${variant}`;
    const negativeWebsocket = negativeLocalhostWebsocket && variant === "no-localhost-wildcard";
    const doomTerminal = variant === "no-unsafe-eval" ? "doom-error" : "doom-game-ready";
    const events = [
      { type: "probe-init" },
      { type: "csp-effective", details: { present: true, policy: rewriteCsp(mainCsp, variant) } },
      {
        type: "doom-csp-effective",
        details: { present: true, policy: rewriteCsp(doomCsp, variant) },
      },
      { type: "renderer-boot" },
      negativeWebsocket ? { type: "sidecar-websocket-error" } : { type: "sidecar-websocket-open" },
      ...(negativeWebsocket
        ? [{ type: "csp-violation", details: { effectiveDirective: "connect-src" } }]
        : []),
      { type: "doom-support", details: { offscreenCanvas: true, jspi: true } },
      ...(omitDoomTerminal ? [] : [{ type: doomTerminal }]),
      { type: "probe-complete" },
    ];
    writeFileSync(
      join(dir, `${label}-security-runtime-events.jsonl`),
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
    writeFileSync(
      join(dir, `${label}-packaged-security-probe-report.json`),
      JSON.stringify({
        outcome: "pass",
        runtimeEvidence: {
          enabled: true,
          variant,
          eventsPathPresent: true,
          rendererBoot: true,
          rendererMeasured: true,
          sidecarWebSocketOpen: !negativeWebsocket,
          sidecarWebSocketMeasured: true,
          variantApplied: true,
          doomMeasured: true,
          doomTerminalState: omitDoomTerminal ? "missing" : doomTerminal,
          doomGameReady: doomTerminal === "doom-game-ready",
          doomSupport: { offscreenCanvas: true, jspi: true },
          cspViolations: negativeWebsocket ? [{ effectiveDirective: "connect-src" }] : [],
          probeComplete: true,
          measurementComplete: true,
          requiredSignalsMissing: [],
        },
      }),
    );
  }
  return dir;
}

function runGate(dir, env = {}) {
  return spawnSync(process.execPath, [gate, dir], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_SHA: fixtureSha, ...env },
  });
}

test("runtime artifact gate accepts complete positive and controlled-negative evidence", () => {
  const result = runGate(writeFixture());
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("security-runtime-artifact=no-localhost-wildcard");
});

test("runtime artifact gate fails closed when a Doom terminal outcome is absent", () => {
  const result = runGate(writeFixture({ omitDoomTerminal: true }));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Doom");
});

test("runtime artifact gate rejects a no-localhost websocket failure as proof of removal", () => {
  const result = runGate(writeFixture({ negativeLocalhostWebsocket: true }));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("without localhost wildcard");
});

test("runtime artifact gate rejects provenance from a different SHA", () => {
  const result = runGate(writeFixture(), {
    GITHUB_SHA: "ffffffffffffffffffffffffffffffffffffffff",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("expected exact GITHUB_SHA");
});

test("runtime artifact gate rejects effective CSP that does not match the variant", () => {
  const dir = writeFixture();
  const eventsPath = join(dir, "runtime-no-unsafe-eval-security-runtime-events.jsonl");
  const events = readFileSync(eventsPath, "utf8").replace(
    rewriteCsp(mainCsp, "no-unsafe-eval"),
    mainCsp,
  );
  writeFileSync(eventsPath, events);
  const result = runGate(dir);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("effective CSP does not prove requested variant");
});
