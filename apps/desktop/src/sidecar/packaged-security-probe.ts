import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  isKeychainUnavailableError,
  KEYCHAIN_UNAVAILABLE_MESSAGE,
  KeychainUnavailableError,
} from "../shared/keychain-error";
import { app, safeStorage } from "./electron-shim";

const REPORT_FILE = "packaged-security-probe.json";
const PROBE_TEXT = "modus-packaged-security-probe-v1";

const EXPECTED_CSP_DIRECTIVES: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-eval'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "connect-src": [
    "'self'",
    "ipc:",
    "http://ipc.localhost",
    "http://localhost:*",
    "ws://localhost:*",
    "http://127.0.0.1:*",
    "ws://127.0.0.1:*",
  ],
  "worker-src": ["'self'", "blob:"],
  "frame-src": ["modus-game://home", "'self'"],
  "img-src": ["'self'", "data:", "blob:", "https:"],
  "font-src": ["'self'", "data:"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'none'"],
  "frame-ancestors": ["'none'"],
};

type RuntimeProbeEvent = {
  type?: unknown;
  details?: unknown;
};

export type SecurityRuntimeEvidence = {
  enabled: boolean;
  variant: string;
  eventsPathPresent: boolean;
  eventsCount: number;
  rendererBoot: boolean;
  rendererBootTimeout: boolean;
  rendererMeasured: boolean;
  sidecarWebSocketOpen: boolean;
  sidecarWebSocketErrorCount: number;
  sidecarWebSocketCloseCount: number;
  sidecarWebSocketMeasured: boolean;
  cspViolations: Record<string, unknown>[];
  effectiveCsp: Record<string, unknown>;
  doomEffectiveCsp: Record<string, unknown>;
  variantApplied: boolean;
  doomSupport: Record<string, unknown>;
  doomGameReady: boolean;
  doomTerminalState: string;
  doomMeasured: boolean;
  probeComplete: boolean;
  measurementComplete: boolean;
  requiredSignalsMissing: string[];
};

function detailObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readRuntimeEvents(eventsPath: string): RuntimeProbeEvent[] {
  if (!existsSync(eventsPath)) return [];
  return readFileSync(eventsPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as RuntimeProbeEvent;
      } catch {
        return { type: "malformed" };
      }
    });
}

export function summarizeSecurityRuntimeEvents(
  events: RuntimeProbeEvent[],
  options: { enabled?: boolean; variant?: string; eventsPathPresent?: boolean } = {},
): SecurityRuntimeEvidence {
  const types = new Set(events.map((event) => String(event.type ?? "")));
  const detailsByType = (type: string) =>
    detailObject(events.find((event) => event.type === type)?.details);
  const violations = events
    .filter((event) => event.type === "csp-violation")
    .slice(0, 10)
    .map((event) => detailObject(event.details));
  const terminalTypes = [
    "doom-game-ready",
    "doom-ready-indirect",
    "doom-error",
    "doom-timeout",
    "doom-activation-error",
  ];
  const doomTerminalState = terminalTypes.find((type) => types.has(type)) ?? "missing";
  const sidecarWebSocketErrorCount = events.filter(
    (event) => event.type === "sidecar-websocket-error",
  ).length;
  const sidecarWebSocketCloseCount = events.filter(
    (event) => event.type === "sidecar-websocket-close",
  ).length;
  const connectSrcViolation = events.some(
    (event) =>
      event.type === "csp-violation" &&
      String(detailObject(event.details).effectiveDirective ?? "").includes("connect-src"),
  );
  const effectiveCsp = detailsByType("csp-effective");
  const doomEffectiveCsp = detailsByType("doom-csp-effective");
  const variant = options.variant ?? "baseline";
  const cspVariantApplied = (policyValue: unknown, doom: boolean) => {
    const policy = String(policyValue ?? "");
    if (!policy) return false;
    const hasUnsafeEval = policy.includes("'unsafe-eval'");
    const hasWsLocalhost = policy.includes("ws://localhost:*");
    const hasHttpLocalhost = policy.includes("http://localhost:*");
    const loopbackPresent = doom ? hasWsLocalhost : hasWsLocalhost && hasHttpLocalhost;
    const loopbackRemoved = doom ? !hasWsLocalhost : !hasWsLocalhost && !hasHttpLocalhost;
    if (variant === "no-unsafe-eval") return !hasUnsafeEval && loopbackPresent;
    if (variant === "no-localhost-wildcard") return hasUnsafeEval && loopbackRemoved;
    return hasUnsafeEval && loopbackPresent;
  };
  const variantApplied =
    effectiveCsp.present === true &&
    doomEffectiveCsp.present === true &&
    cspVariantApplied(effectiveCsp.policy, false) &&
    cspVariantApplied(doomEffectiveCsp.policy, true);
  const rendererMeasured = types.has("renderer-boot") || types.has("renderer-boot-timeout");
  const sidecarWebSocketMeasured =
    types.has("sidecar-websocket-open") ||
    sidecarWebSocketErrorCount > 0 ||
    sidecarWebSocketCloseCount > 0 ||
    connectSrcViolation;
  const requiredSignalsMissing = [
    types.has("probe-init") ? undefined : "probe-init",
    types.has("csp-effective") ? undefined : "csp-effective",
    types.has("doom-csp-effective") ? undefined : "doom-csp-effective",
    variantApplied ? undefined : "csp-variant-application",
    rendererMeasured ? undefined : "renderer-boot-outcome",
    sidecarWebSocketMeasured ? undefined : "sidecar-websocket-outcome",
    doomTerminalState === "missing" ? "doom-terminal" : undefined,
    types.has("probe-complete") ? undefined : "probe-complete",
  ].filter((value): value is string => Boolean(value));
  return {
    enabled: options.enabled === true,
    variant: options.variant ?? "baseline",
    eventsPathPresent: options.eventsPathPresent === true,
    eventsCount: events.length,
    rendererBoot: types.has("renderer-boot"),
    rendererBootTimeout: types.has("renderer-boot-timeout"),
    rendererMeasured,
    sidecarWebSocketOpen: types.has("sidecar-websocket-open"),
    sidecarWebSocketErrorCount,
    sidecarWebSocketCloseCount,
    sidecarWebSocketMeasured,
    cspViolations: violations,
    effectiveCsp,
    doomEffectiveCsp,
    variantApplied,
    doomSupport: detailsByType("doom-support"),
    doomGameReady: types.has("doom-game-ready"),
    doomTerminalState,
    doomMeasured: doomTerminalState !== "missing",
    probeComplete: types.has("probe-complete"),
    measurementComplete: requiredSignalsMissing.length === 0,
    requiredSignalsMissing,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForSecurityRuntimeEvidence(eventsPath: string, variant: string) {
  const deadline = Date.now() + 52_000;
  let summary = summarizeSecurityRuntimeEvents([], {
    enabled: true,
    variant,
    eventsPathPresent: existsSync(eventsPath),
  });
  while (Date.now() < deadline) {
    summary = summarizeSecurityRuntimeEvents(readRuntimeEvents(eventsPath), {
      enabled: true,
      variant,
      eventsPathPresent: existsSync(eventsPath),
    });
    if (summary.probeComplete) return summary;
    await sleep(250);
  }
  return summary;
}

type CspEvaluation = {
  present: boolean;
  valid: boolean;
  missingDirectives: string[];
  unexpectedDirectives: string[];
  mismatchedDirectives: string[];
  duplicateDirectives: string[];
};

function directiveMap(content: string): {
  directives: Map<string, string[]>;
  duplicateDirectives: string[];
} {
  const directives = new Map<string, string[]>();
  const duplicateDirectives: string[] = [];
  for (const part of content.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...values] = tokens;
    if (!name) continue;
    if (directives.has(name)) duplicateDirectives.push(name);
    directives.set(name, values);
  }
  return { directives, duplicateDirectives };
}

function sameValues(left: string[] | undefined, right: string[]): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

export function evaluatePackagedCsp(html: string): CspEvaluation {
  const tag = html.match(/<meta\s+[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i)?.[0];
  const contentMatch = tag?.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const content = contentMatch?.[1] ?? contentMatch?.[2];
  if (!content) {
    return {
      present: false,
      valid: false,
      missingDirectives: Object.keys(EXPECTED_CSP_DIRECTIVES),
      unexpectedDirectives: [],
      mismatchedDirectives: [],
      duplicateDirectives: [],
    };
  }
  const { directives: actual, duplicateDirectives } = directiveMap(content);
  const missingDirectives: string[] = [];
  const mismatchedDirectives: string[] = [];
  for (const [name, expected] of Object.entries(EXPECTED_CSP_DIRECTIVES)) {
    if (!actual.has(name)) missingDirectives.push(name);
    else if (!sameValues(actual.get(name), expected)) mismatchedDirectives.push(name);
  }
  const unexpectedDirectives = [...actual.keys()].filter(
    (name) => !(name in EXPECTED_CSP_DIRECTIVES),
  );
  return {
    present: true,
    valid:
      missingDirectives.length === 0 &&
      mismatchedDirectives.length === 0 &&
      unexpectedDirectives.length === 0 &&
      duplicateDirectives.length === 0,
    missingDirectives,
    unexpectedDirectives,
    mismatchedDirectives,
    duplicateDirectives,
  };
}

function writeReport(reportPath: string, report: unknown): void {
  const temporary = `${reportPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  renameSync(temporary, reportPath);
}

export async function runPackagedSecurityProbe(log: (line: string) => void = console.log) {
  const userData = app.getPath("userData");
  const reportPath = join(userData, REPORT_FILE);
  const plaintextKeyPath = join(userData, ".storage-key");
  const migrationCiphertextHex = process.env.MODUS_SECURITY_PROBE_MIGRATION_CIPHERTEXT_HEX;
  const migrationPlaintext = process.env.MODUS_SECURITY_PROBE_MIGRATION_PLAINTEXT;
  const migrationEvidence: Record<string, unknown> = {
    plaintextRemnantPresentAtStart: existsSync(plaintextKeyPath),
    plaintextRemnantRemoved: false,
    preseededCiphertextPresent: Boolean(migrationCiphertextHex && migrationPlaintext),
    preseededCiphertextDecrypts: false,
    keychainOnlyDecryption: false,
  };
  let report: Record<string, unknown>;
  try {
    const resourcesPath = process.resourcesPath;
    const rendererIndex = resourcesPath ? join(resourcesPath, "renderer", "index.html") : undefined;
    const html =
      rendererIndex && existsSync(rendererIndex) ? readFileSync(rendererIndex, "utf8") : "";
    const csp = evaluatePackagedCsp(html);
    const encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable();
    if (!encryptionAvailable) {
      throw new KeychainUnavailableError();
    }
    const ciphertext = await safeStorage.encryptStringAsync(PROBE_TEXT);
    const decrypted = await safeStorage.decryptStringAsync(ciphertext);
    const roundTrip = decrypted.result === PROBE_TEXT && decrypted.shouldReEncrypt === false;
    if (migrationCiphertextHex && migrationPlaintext) {
      const migrated = await safeStorage.decryptStringAsync(
        Buffer.from(migrationCiphertextHex, "hex"),
      );
      migrationEvidence.preseededCiphertextDecrypts =
        migrated.result === migrationPlaintext && migrated.shouldReEncrypt === false;
    }
    const plaintextKeyAbsent = !existsSync(plaintextKeyPath);
    migrationEvidence.plaintextRemnantRemoved =
      migrationEvidence.plaintextRemnantPresentAtStart === true && plaintextKeyAbsent;
    migrationEvidence.keychainOnlyDecryption =
      migrationEvidence.plaintextRemnantPresentAtStart === false &&
      migrationEvidence.preseededCiphertextDecrypts === true;
    const runtimeProbeEnabled = process.env.MODUS_SECURITY_RUNTIME_PROBE === "1";
    const runtimeVariant = ["no-unsafe-eval", "no-localhost-wildcard"].includes(
      process.env.MODUS_SECURITY_PROBE_CSP_VARIANT ?? "",
    )
      ? String(process.env.MODUS_SECURITY_PROBE_CSP_VARIANT)
      : "baseline";
    const runtimeEventsPath = process.env.MODUS_SECURITY_RUNTIME_EVENTS_OUT;
    const runtimeEvidence =
      runtimeProbeEnabled && runtimeEventsPath
        ? await waitForSecurityRuntimeEvidence(runtimeEventsPath, runtimeVariant)
        : undefined;
    const runtimeMeasured = runtimeEvidence === undefined || runtimeEvidence.measurementComplete;
    const pass =
      encryptionAvailable && roundTrip && plaintextKeyAbsent && csp.valid && runtimeMeasured;
    report = {
      schemaVersion: 1,
      outcome: pass ? "pass" : "failed",
      platform: process.platform,
      arch: process.arch,
      keychainBackend: "reverse-rpc",
      encryptionAvailable,
      roundTrip,
      plaintextKeyAbsent,
      ciphertextBytes: ciphertext.length,
      rendererIndexPresent: html.length > 0,
      csp,
      cspAudit: {
        scriptSrcUnsafeEval: {
          decision: "measured-by-runtime-probe",
          evidence:
            "runtimeEvidence records baseline and no-unsafe-eval renderer/CSP/Doom outcomes without changing production CSP",
        },
        connectSrcLoopback: {
          decision: "measured-by-runtime-probe",
          evidence:
            "runtimeEvidence records baseline and no-localhost-wildcard sidecar WebSocket outcomes without changing production CSP",
        },
      },
      runtimeEvidence,
      migrationEvidence,
      probeEpoch: Math.floor(Date.now() / 1000),
    };
  } catch (error) {
    report = {
      schemaVersion: 1,
      outcome: "failed",
      platform: process.platform,
      arch: process.arch,
      keychainBackend: "reverse-rpc",
      failure: isKeychainUnavailableError(error)
        ? KEYCHAIN_UNAVAILABLE_MESSAGE
        : error instanceof Error
          ? error.message
          : String(error),
      failureCode: isKeychainUnavailableError(error) ? "keychain_unavailable" : undefined,
      plaintextKeyAbsent: !existsSync(plaintextKeyPath),
      migrationEvidence,
      probeEpoch: Math.floor(Date.now() / 1000),
    };
  }
  writeReport(reportPath, report);
  log(`MODUS_PACKAGED_SECURITY_PROBE outcome=${String(report.outcome)} report=${reportPath}`);
  return report;
}
