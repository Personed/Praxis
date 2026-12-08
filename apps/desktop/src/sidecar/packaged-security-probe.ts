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
    const pass = encryptionAvailable && roundTrip && plaintextKeyAbsent && csp.valid;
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
          decision: "retained-pending-dynamic-proof",
          evidence:
            "packaged renderer ships Emscripten/WebAssembly doom runtime; no exact-SHA packaged negative proof shows removal is safe",
        },
        connectSrcLoopback: {
          decision: "127.0.0.1-required-localhost-wildcard-pending",
          evidence:
            "renderer/src/tauri/ws-transport.ts opens the sidecar websocket at ws://127.0.0.1:<port>; broader localhost wildcard necessity remains indeterminate",
        },
      },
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
