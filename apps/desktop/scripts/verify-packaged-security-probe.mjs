#!/usr/bin/env node
/**
 * Executes the packaged desktop app in probe mode and validates SEC-06 runtime
 * evidence from the OS keychain plus the renderer CSP actually shipped in the
 * package. The report is fixed-shape telemetry only; key material and probe
 * ciphertext are never copied into CI logs.
 *
 * Migration evidence is a three-boot chain against the same native keychain:
 *   1. a seeded plaintext remnant migrates and is removed;
 *   2. a fresh userData with no plaintext decrypts bytes encrypted with that
 *      exact legacy key, so the keychain alone must be supplying the bytes;
 *   3. a contradictory plaintext remnant fails closed and is preserved.
 */
import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

const platform = process.platform;
if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
  console.error("packaged security probe validation supports macOS, Windows and Linux");
  process.exit(1);
}

const MIGRATION_TEXT = "modus-packaged-security-migration-v1";
const REPORT_NAME = "packaged-security-probe.json";

function walk(root, out = []) {
  if (!existsSync(root)) return out;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    out.push(path);
    if (entry.isDirectory()) walk(path, out);
  }
  return out;
}

function fail(message, childLog = "") {
  console.error(`packaged security probe validation failed: ${message}`);
  if (childLog) console.error(`--- app output tail ---\n${childLog.slice(-6000)}`);
  process.exit(1);
}

function bundleEntries() {
  const roots = [];
  const direct = join("target", "release", "bundle");
  if (existsSync(direct)) roots.push(direct);
  if (existsSync("target")) {
    for (const entry of readdirSync("target", { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "release") continue;
      const root = join("target", entry.name, "release", "bundle");
      if (existsSync(root)) roots.push(root);
    }
  }
  return roots.flatMap((root) => walk(root));
}

function packagedExecutable() {
  const entries = bundleEntries();
  if (platform === "darwin") {
    const app = entries.find(
      (path) =>
        path.endsWith(join("release", "bundle", "macos", "Modus.app")) &&
        statSync(path).isDirectory(),
    );
    if (!app) fail("macOS Modus.app bundle not found");
    for (const name of ["modus", "Modus", "app"]) {
      const exe = join(app, "Contents", "MacOS", name);
      if (existsSync(exe)) return { exe, installCleanup: undefined };
    }
    fail("macOS bundle executable not found");
  }
  if (platform === "linux") {
    const deb = entries.find(
      (path) => path.includes(join("release", "bundle", "deb")) && path.endsWith(".deb"),
    );
    if (!deb) fail("Linux .deb package not found");
    // apt-get treats an argument without a leading `/` or `./` as a package
    // NAME, not a file path — a relative `target/...` path fails with
    // "Unable to locate package". Resolve to an absolute path first.
    const debAbsolute = resolve(deb);
    const installed = spawnSync(
      "sudo",
      ["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", debAbsolute],
      { stdio: "inherit", timeout: 180_000 },
    );
    if (installed.error) fail(`Linux .deb install failed: ${installed.error.message}`);
    if (installed.status !== 0) fail(`Linux .deb install exited ${installed.status}`);
    const exe = "/usr/bin/modus";
    if (!existsSync(exe)) fail(`installed executable missing at ${exe}`);
    return {
      exe,
      installCleanup: () => {
        if (process.env.MODUS_SECURITY_PROBE_SKIP_PURGE === "1") {
          console.log(
            "probe cleanup: purge skipped (MODUS_SECURITY_PROBE_SKIP_PURGE=1; CI owns the lifecycle)",
          );
          return;
        }
        spawnSync(
          "sudo",
          ["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "purge", "-y", "modus"],
          {
            stdio: "ignore",
            timeout: 120_000,
          },
        );
      },
    };
  }
  const installer = entries.find(
    (path) =>
      path.includes(join("release", "bundle", "nsis")) &&
      path.toLowerCase().endsWith(".exe") &&
      !path.toLowerCase().endsWith(".sig.exe"),
  );
  if (!installer) fail("Windows NSIS installer not found");
  const installed = spawnSync(installer, ["/S"], { stdio: "inherit", timeout: 120_000 });
  if (installed.error) fail(`Windows silent install failed: ${installed.error.message}`);
  if (installed.status !== 0) fail(`Windows silent install exited ${installed.status}`);
  const root = join(process.env.LOCALAPPDATA ?? "", "Modus");
  const exe = join(root, "modus.exe");
  if (!existsSync(exe)) fail(`installed executable missing at ${exe}`);
  const uninstaller = join(root, "uninstall.exe");
  return {
    exe,
    installCleanup: existsSync(uninstaller)
      ? () => spawnSync(uninstaller, ["/S"], { stdio: "ignore", timeout: 60_000 })
      : undefined,
  };
}

function reportTelemetry(report) {
  // Fixed-shape telemetry only — never key material, ciphertext bytes content,
  // or variable-length secrets. Booleans and the probe's own failure string.
  return `outcome=${String(report.outcome)} failure=${String(report.failure ?? "none")} encryptionAvailable=${String(report.encryptionAvailable)} roundTrip=${String(report.roundTrip)} plaintextKeyAbsent=${String(report.plaintextKeyAbsent)} rendererIndexPresent=${String(report.rendererIndexPresent)} csp.present=${String(report.csp?.present)} csp.valid=${String(report.csp?.valid)} migration=${JSON.stringify(report.migrationEvidence ?? {})}`;
}

function validateCommonPassReport(report) {
  const expected = [
    ["schemaVersion", 1],
    ["outcome", "pass"],
    ["platform", platform],
    ["keychainBackend", "reverse-rpc"],
    ["encryptionAvailable", true],
    ["roundTrip", true],
    ["plaintextKeyAbsent", true],
    ["rendererIndexPresent", true],
  ];
  for (const [key, value] of expected) {
    if (report[key] !== value)
      fail(
        `report ${key}=${String(report[key])}, expected ${String(value)} — ${reportTelemetry(report)}`,
      );
  }
  if (report.arch !== process.arch)
    fail(`report arch=${report.arch}, expected ${process.arch} — ${reportTelemetry(report)}`);
  if (report.csp?.valid !== true || report.csp?.present !== true) {
    fail(
      `packaged renderer CSP invalid: ${JSON.stringify(report.csp)} — ${reportTelemetry(report)}`,
    );
  }
  if (Array.isArray(report.csp?.duplicateDirectives) && report.csp.duplicateDirectives.length > 0) {
    fail(`packaged renderer CSP has duplicate directives — ${reportTelemetry(report)}`);
  }
  const age = Math.floor(Date.now() / 1000) - Number(report.probeEpoch ?? 0);
  if (!Number.isFinite(age) || age < 0 || age > 600) fail("report probeEpoch is stale or invalid");
  if (typeof report.ciphertextBytes !== "number" || report.ciphertextBytes < 29) {
    fail("probe ciphertext shape is invalid");
  }
}

function validateMigrationReport(report) {
  validateCommonPassReport(report);
  const migration = report.migrationEvidence ?? {};
  const expected = {
    plaintextRemnantPresentAtStart: true,
    plaintextRemnantRemoved: true,
    preseededCiphertextPresent: true,
    preseededCiphertextDecrypts: true,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (migration[key] !== value) {
      fail(
        `migration evidence ${key}=${String(migration[key])}, expected ${value} — ${reportTelemetry(report)}`,
      );
    }
  }
}

function validateKeychainOnlyReport(report) {
  validateCommonPassReport(report);
  const migration = report.migrationEvidence ?? {};
  if (migration.plaintextRemnantPresentAtStart !== false) {
    fail(`keychain-only boot unexpectedly saw plaintext — ${reportTelemetry(report)}`);
  }
  if (migration.preseededCiphertextDecrypts !== true || migration.keychainOnlyDecryption !== true) {
    fail(`keychain-only boot did not decrypt the legacy ciphertext — ${reportTelemetry(report)}`);
  }
}

function validateDisagreementReport(report, plaintextPath, expectedHex) {
  if (report.outcome !== "failed") {
    fail(
      `disagreement boot outcome=${String(report.outcome)}, expected failed — ${reportTelemetry(report)}`,
    );
  }
  if (!String(report.failure ?? "").includes("disagree")) {
    fail(
      `disagreement boot failure is not classified as key disagreement — ${reportTelemetry(report)}`,
    );
  }
  if (report.plaintextKeyAbsent !== false) {
    fail(`disagreement boot did not preserve the plaintext remnant — ${reportTelemetry(report)}`);
  }
  if (!existsSync(plaintextPath) || readFileSync(plaintextPath, "utf8") !== expectedHex) {
    fail("disagreement plaintext remnant was removed or mutated");
  }
}

function validateRuntimeReport(report, variant) {
  const evidence = report.runtimeEvidence ?? {};
  const required = {
    enabled: true,
    variant,
    eventsPathPresent: true,
    rendererMeasured: true,
    sidecarWebSocketMeasured: true,
    variantApplied: true,
    doomMeasured: true,
    probeComplete: true,
    measurementComplete: true,
  };
  for (const [key, value] of Object.entries(required)) {
    if (evidence[key] !== value) {
      fail(
        `runtime evidence ${key}=${String(evidence[key])}, expected ${String(value)} missing=${JSON.stringify(evidence.requiredSignalsMissing ?? [])}`,
      );
    }
  }
  if (
    !Array.isArray(evidence.requiredSignalsMissing) ||
    evidence.requiredSignalsMissing.length !== 0
  ) {
    fail(
      `runtime evidence is incomplete: ${JSON.stringify(evidence.requiredSignalsMissing ?? [])}`,
    );
  }
  validateCommonPassReport(report);
  const productionProofVariant = variant === "baseline" || variant === "no-localhost-wildcard";
  if (productionProofVariant && evidence.rendererBoot !== true) {
    fail(`${variant} renderer did not boot without localhost wildcard`);
  }
  if (productionProofVariant && evidence.sidecarWebSocketOpen !== true) {
    fail(`${variant} sidecar websocket did not open without localhost wildcard`);
  }
  if (
    productionProofVariant &&
    evidence.cspViolations?.some?.((violation) =>
      String(violation?.effectiveDirective ?? "").includes("connect-src"),
    )
  ) {
    fail(`${variant} recorded a connect-src CSP violation without localhost wildcard`);
  }
  if (
    productionProofVariant &&
    evidence.doomSupport?.offscreenCanvas === true &&
    evidence.doomSupport?.jspi === true &&
    evidence.doomGameReady !== true
  ) {
    fail(
      `${variant} runtime supports JSPI/OffscreenCanvas but Doom did not reach game-ready: ${String(evidence.doomTerminalState)}`,
    );
  }
}

function runtimeTelemetry(report) {
  const evidence = report.runtimeEvidence ?? {};
  return `rendererBoot=${String(evidence.rendererBoot)} wsOpen=${String(evidence.sidecarWebSocketOpen)} doom=${String(evidence.doomTerminalState)} gameReady=${String(evidence.doomGameReady)} jspi=${String(evidence.doomSupport?.jspi)} offscreen=${String(evidence.doomSupport?.offscreenCanvas)} cspViolations=${Array.isArray(evidence.cspViolations) ? evidence.cspViolations.length : 0}`;
}

function artifactPathFor(label) {
  const base = process.env.MODUS_SECURITY_PROBE_REPORT_OUT;
  if (!base) return undefined;
  if (label === "migration") return base;
  return join(dirname(base), `${label}-packaged-security-probe-report.json`);
}

function copyReportArtifact(reportPath, label) {
  const destination = artifactPathFor(label);
  if (!destination) return;
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(reportPath, destination);
  console.log(`packaged security probe ${label} report copied to ${destination}`);
}

function copyRuntimeEventsArtifact(eventsPath, label) {
  const base = process.env.MODUS_SECURITY_PROBE_REPORT_OUT;
  if (!base || !existsSync(eventsPath)) return;
  const destination = join(dirname(base), `${label}-security-runtime-events.jsonl`);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(eventsPath, destination);
  console.log(`packaged security probe ${label} runtime events copied to ${destination}`);
}

function writeProvenanceArtifact() {
  const base = process.env.MODUS_SECURITY_PROBE_REPORT_OUT;
  if (!base) return;
  const git = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  const sourceSha = (process.env.GITHUB_SHA || git.stdout.trim() || "unknown").trim();
  const destination = join(dirname(base), "security-probe-provenance.json");
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(
    destination,
    JSON.stringify(
      {
        schemaVersion: 1,
        sourceSha,
        githubRunId: process.env.GITHUB_RUN_ID,
        githubRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
        platform,
        arch: process.arch,
        probeStartedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log(`packaged security probe provenance sourceSha=${sourceSha}`);
}

function deriveStorageKey(hex) {
  return scryptSync(hex + hostname() + userInfo().username, "modus", 32);
}

function encryptWithKeyHex(hex, text) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveStorageKey(hex), iv);
  return Buffer.concat([
    iv,
    cipher.update(text, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("hex");
}

function seedPlaintextKey(userData, hex) {
  mkdirSync(userData, { recursive: true });
  const path = join(userData, ".storage-key");
  writeFileSync(path, hex, { mode: 0o600 });
  return path;
}

function terminateChild(child) {
  try {
    if (platform === "win32" && child.pid) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  } catch {
    // Best effort only; CI runners are disposable and the probe must remain fail-closed.
  }
}

async function runProbeBoot(exe, label, extraEnv = {}, runtimeVariant = undefined) {
  const configHome = mkdtempSync(join(tmpdir(), `modus-security-probe-${label}-`));
  const userData = join(configHome, "modus");
  const reportPath = join(userData, REPORT_NAME);
  return {
    configHome,
    userData,
    reportPath,
    async execute() {
      const runtimeEventsPath = join(configHome, "security-runtime-events.jsonl");
      const env = {
        ...process.env,
        MODUS_PACKAGED_SECURITY_PROBE: "1",
        XDG_CONFIG_HOME: configHome,
        ...extraEnv,
      };
      if (runtimeVariant) {
        env.MODUS_SECURITY_RUNTIME_PROBE = "1";
        env.MODUS_SECURITY_RUNTIME_EVENTS_OUT = runtimeEventsPath;
        env.MODUS_SECURITY_PROBE_CSP_VARIANT = runtimeVariant;
      }
      if (platform === "linux") {
        // Isolate the whole home directory, not only XDG_CONFIG_HOME: the secret
        // service itself lives in the D-Bus session, but every storage path of the
        // packaged app must stay inside the disposable directory.
        env.HOME = configHome;
        env.XDG_DATA_HOME = join(configHome, ".local", "share");
        env.XDG_CACHE_HOME = join(configHome, ".cache");
      }
      const child = spawn(exe, [], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: platform !== "win32",
      });
      let output = "";
      child.stdout?.on("data", (chunk) => {
        output = `${output}${chunk}`.slice(-12000);
      });
      child.stderr?.on("data", (chunk) => {
        output = `${output}${chunk}`.slice(-12000);
      });
      const deadline = Date.now() + 90_000;
      let sawExit = false;
      child.once("exit", () => {
        sawExit = true;
      });
      while (Date.now() < deadline) {
        if (existsSync(reportPath)) break;
        if (sawExit)
          fail(`${label}: packaged app exited before writing a security probe report`, output);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
      try {
        if (!existsSync(reportPath))
          fail(`${label}: timed out waiting for packaged security probe report`, output);
        copyReportArtifact(reportPath, label);
        if (runtimeVariant) copyRuntimeEventsArtifact(runtimeEventsPath, label);
        return {
          report: JSON.parse(readFileSync(reportPath, "utf8")),
          output,
        };
      } finally {
        terminateChild(child);
      }
    },
    cleanup() {
      rmSync(configHome, { recursive: true, force: true });
    },
  };
}

writeProvenanceArtifact();
const { exe, installCleanup } = packagedExecutable();
const boots = [];
try {
  const migrationKeyHex = randomBytes(32).toString("hex");
  const migrationCiphertextHex = encryptWithKeyHex(migrationKeyHex, MIGRATION_TEXT);
  const migrationEnv = {
    MODUS_SECURITY_PROBE_MIGRATION_CIPHERTEXT_HEX: migrationCiphertextHex,
    MODUS_SECURITY_PROBE_MIGRATION_PLAINTEXT: MIGRATION_TEXT,
  };

  const migration = await runProbeBoot(exe, "migration", migrationEnv);
  boots.push(migration);
  seedPlaintextKey(migration.userData, migrationKeyHex);
  const migrationRun = await migration.execute();
  validateMigrationReport(migrationRun.report);
  if (existsSync(join(migration.userData, ".storage-key"))) {
    fail("migration boot left the plaintext remnant behind", migrationRun.output);
  }
  console.log(
    "packaged-security-migration=pass remnant=migrated-and-removed exact-key-ciphertext=decrypts",
  );

  const keychainOnly = await runProbeBoot(exe, "keychain-only", migrationEnv);
  boots.push(keychainOnly);
  const keychainRun = await keychainOnly.execute();
  validateKeychainOnlyReport(keychainRun.report);
  console.log(
    "packaged-security-keychain-only=pass plaintext=never-present legacy-ciphertext=decrypts",
  );

  const disagreement = await runProbeBoot(exe, "disagreement");
  boots.push(disagreement);
  let disagreementKeyHex = randomBytes(32).toString("hex");
  if (disagreementKeyHex === migrationKeyHex) {
    disagreementKeyHex = randomBytes(32).toString("hex");
  }
  const disagreementPath = seedPlaintextKey(disagreement.userData, disagreementKeyHex);
  const disagreementRun = await disagreement.execute();
  validateDisagreementReport(disagreementRun.report, disagreementPath, disagreementKeyHex);
  console.log("packaged-security-disagreement=pass failure=classified plaintext-remnant=preserved");

  const runtimeReports = {};
  for (const variant of ["baseline", "no-unsafe-eval", "no-localhost-wildcard"]) {
    const label = `runtime-${variant}`;
    const boot = await runProbeBoot(exe, label, {}, variant);
    boots.push(boot);
    const run = await boot.execute();
    validateRuntimeReport(run.report, variant);
    runtimeReports[variant] = run.report;
    console.log(`packaged-security-runtime-${variant}=pass ${runtimeTelemetry(run.report)}`);
  }

  console.log(
    `packaged-security-runtime-comparison=pass baseline-doom=${String(runtimeReports.baseline.runtimeEvidence?.doomTerminalState)} no-eval-doom=${String(runtimeReports["no-unsafe-eval"].runtimeEvidence?.doomTerminalState)} no-localhost-ws=${String(runtimeReports["no-localhost-wildcard"].runtimeEvidence?.sidecarWebSocketOpen)}`,
  );

  console.log(
    `packaged-security-probe=pass platform=${platform} arch=${process.arch} keychain=reverse-rpc migration=exact-bytes keychain-only=proven disagreement=fail-closed csp=explicit-valid runtime=measured`,
  );
} finally {
  installCleanup?.();
  for (const boot of boots) boot.cleanup();
}
