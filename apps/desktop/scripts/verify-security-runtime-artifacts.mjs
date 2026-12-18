#!/usr/bin/env node
/**
 * Fail-closed artifact gate for the packaged runtime CSP evidence. The probe
 * validator already executes the application; this gate re-checks the retained
 * reports/events so missing or vacuous runtime evidence cannot pass silently.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "packaged-security-probe/diagnostics";
const variants = ["baseline", "no-unsafe-eval", "no-localhost-wildcard"];
const expectedPolicy = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).app.security.csp;

function fail(message) {
  console.error(`security runtime artifact gate failed: ${message}`);
  process.exit(1);
}

function readJson(path) {
  if (!existsSync(path)) fail(`missing artifact ${path}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(
      `invalid JSON artifact ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const provenancePath = join(dir, "security-probe-provenance.json");
const provenance = readJson(provenancePath);
if (typeof provenance.sourceSha !== "string" || provenance.sourceSha.length < 7) {
  fail("provenance artifact missing sourceSha");
}
if (process.env.GITHUB_SHA && provenance.sourceSha !== process.env.GITHUB_SHA) {
  fail(`provenance sourceSha=${provenance.sourceSha}, expected exact GITHUB_SHA`);
}

for (const variant of variants) {
  const label = `runtime-${variant}`;
  const report = readJson(join(dir, `${label}-packaged-security-probe-report.json`));
  const evidence = report.runtimeEvidence ?? {};
  if (report.outcome !== "pass") fail(`${label}: report outcome=${String(report.outcome)}`);
  for (const [key, expected] of Object.entries({
    enabled: true,
    variant,
    eventsPathPresent: true,
    rendererMeasured: true,
    sidecarWebSocketMeasured: true,
    variantApplied: true,
    probeComplete: true,
    measurementComplete: true,
  })) {
    if (evidence[key] !== expected) {
      fail(
        `${label}: runtimeEvidence.${key}=${String(evidence[key])}, expected ${String(expected)}`,
      );
    }
  }
  if (
    !Array.isArray(evidence.requiredSignalsMissing) ||
    evidence.requiredSignalsMissing.length !== 0
  ) {
    fail(`${label}: missing signals ${JSON.stringify(evidence.requiredSignalsMissing ?? [])}`);
  }

  const eventsPath = join(dir, `${label}-security-runtime-events.jsonl`);
  if (!existsSync(eventsPath)) fail(`${label}: missing retained events artifact`);
  const eventsText = readFileSync(eventsPath, "utf8");
  if (eventsText.includes("token="))
    fail(`${label}: events artifact contains a token-shaped value`);
  const events = eventsText
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        fail(`${label}: malformed JSONL event`);
        return undefined;
      }
    });
  const types = new Set(events.map((event) => event.type));
  for (const type of ["probe-init", "csp-effective", "probe-complete"]) {
    if (!types.has(type)) fail(`${label}: events artifact missing ${type}`);
  }
  const mainEffective = events.find((event) => event.type === "csp-effective")?.details ?? {};
  if (
    mainEffective.present !== true ||
    typeof mainEffective.policy !== "string" ||
    mainEffective.policy !== expectedPolicy
  ) {
    fail(`${label}: effective CSP does not prove requested variant ${variant}`);
  }
  if (!types.has("renderer-boot") && !types.has("renderer-boot-timeout")) {
    fail(`${label}: events artifact missing renderer boot outcome`);
  }
  if (
    !types.has("sidecar-websocket-open") &&
    !types.has("sidecar-websocket-error") &&
    !types.has("sidecar-websocket-close") &&
    !events.some(
      (event) =>
        event.type === "csp-violation" &&
        String(event.details?.effectiveDirective ?? "").includes("connect-src"),
    )
  ) {
    fail(`${label}: events artifact missing sidecar websocket outcome`);
  }
  if (
    !types.has("renderer-boot") ||
    types.has("renderer-boot-timeout") ||
    !types.has("sidecar-websocket-open") ||
    evidence.rendererBoot !== true ||
    evidence.sidecarWebSocketOpen !== true
  ) {
    fail(
      `${label}: production renderer/websocket did not positively boot without localhost wildcard`,
    );
  }
  if (
    evidence.cspViolations?.some?.((v) =>
      String(v?.effectiveDirective ?? "").includes("connect-src"),
    ) ||
    events.some(
      (event) =>
        event.type === "csp-violation" &&
        String(event.details?.effectiveDirective ?? "").includes("connect-src"),
    )
  ) {
    fail(`${label}: connect-src violation recorded without localhost wildcard`);
  }
  console.log(
    `security-runtime-artifact=${variant} events=${events.length} renderer=${String(evidence.rendererBoot)} wsOpen=${String(evidence.sidecarWebSocketOpen)}`,
  );
}

console.log("security runtime artifact gate passed: renderer, websocket and CSP evidence retained");
