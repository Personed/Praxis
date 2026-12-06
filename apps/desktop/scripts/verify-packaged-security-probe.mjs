#!/usr/bin/env node
/**
 * Executes the packaged desktop app in probe mode and validates SEC-06 runtime
 * evidence from the OS keychain plus the renderer CSP actually shipped in the
 * package. The report is fixed-shape telemetry only; key material and probe
 * ciphertext are never copied into CI logs.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

const platform = process.platform;
if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
  console.error("packaged security probe validation supports macOS, Windows and Linux");
  process.exit(1);
}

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
  return `outcome=${String(report.outcome)} failure=${String(report.failure ?? "none")} encryptionAvailable=${String(report.encryptionAvailable)} roundTrip=${String(report.roundTrip)} plaintextKeyAbsent=${String(report.plaintextKeyAbsent)} rendererIndexPresent=${String(report.rendererIndexPresent)} csp.present=${String(report.csp?.present)} csp.valid=${String(report.csp?.valid)}`;
}

function validateReport(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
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
  const age = Math.floor(Date.now() / 1000) - Number(report.probeEpoch ?? 0);
  if (!Number.isFinite(age) || age < 0 || age > 600) fail("report probeEpoch is stale or invalid");
  if (typeof report.ciphertextBytes !== "number" || report.ciphertextBytes < 29) {
    fail("probe ciphertext shape is invalid");
  }
  console.log(
    `packaged-security-probe=pass platform=${report.platform} arch=${report.arch} keychain=reverse-rpc plaintext-key=absent csp=explicit-valid`,
  );
}

const { exe, installCleanup } = packagedExecutable();
const configHome = mkdtempSync(join(tmpdir(), "modus-security-probe-home-"));
const reportPath = join(configHome, "modus", "packaged-security-probe.json");
const env = {
  ...process.env,
  MODUS_PACKAGED_SECURITY_PROBE: "1",
  XDG_CONFIG_HOME: configHome,
};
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

function terminate() {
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

const deadline = Date.now() + 90_000;
let sawExit = false;
child.once("exit", () => {
  sawExit = true;
});
while (Date.now() < deadline) {
  if (existsSync(reportPath)) break;
  if (sawExit) fail("packaged app exited before writing a security probe report", output);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
}
try {
  if (!existsSync(reportPath)) fail("timed out waiting for packaged security probe report", output);
  // Copy the report artifact BEFORE validating it: a failed probe is exactly
  // the case where the diagnostics are needed, and validateReport fail()s
  // exit the process. Without this ordering a failing probe is indiagnosable.
  if (process.env.MODUS_SECURITY_PROBE_REPORT_OUT) {
    const { copyFileSync, mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    mkdirSync(dirname(process.env.MODUS_SECURITY_PROBE_REPORT_OUT), { recursive: true });
    copyFileSync(reportPath, process.env.MODUS_SECURITY_PROBE_REPORT_OUT);
    console.log(
      `packaged security probe report copied to ${process.env.MODUS_SECURITY_PROBE_REPORT_OUT}`,
    );
  }
  validateReport(reportPath);
} finally {
  terminate();
  installCleanup?.();
  rmSync(configHome, { recursive: true, force: true });
}
