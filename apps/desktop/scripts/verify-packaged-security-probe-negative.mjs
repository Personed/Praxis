#!/usr/bin/env node
/**
 * Negative control for the Linux packaged security probe: runs the SAME probe
 * mode of the packaged app WITHOUT any secret-service daemon on the D-Bus
 * session. The product must fail closed — the probe report must show
 * outcome=failed, encryption never silently available, and above all no
 * plaintext `.storage-key` remnant may be created as a fallback. If the app
 * "passes" without a secret service, the keychain boundary is broken and this
 * control exits non-zero.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

if (process.platform !== "linux") {
  console.error("packaged security probe negative control is Linux-only");
  process.exit(1);
}

const exe = "/usr/bin/modus";
if (!existsSync(exe)) {
  console.error("negative control requires the installed packaged app at /usr/bin/modus");
  process.exit(1);
}

function fail(message, childLog = "") {
  console.error(`negative control failed: ${message}`);
  if (childLog) console.error(`--- app output tail ---\n${childLog.slice(-4000)}`);
  process.exit(1);
}

const home = mkdtempSync(join(tmpdir(), "modus-security-probe-negative-"));
const reportPath = join(home, "modus", "packaged-security-probe.json");
const env = {
  ...process.env,
  MODUS_PACKAGED_SECURITY_PROBE: "1",
  XDG_CONFIG_HOME: home,
  XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_CACHE_HOME: join(home, ".cache"),
  HOME: home,
};

const child = spawn(exe, [], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
let output = "";
child.stdout?.on("data", (chunk) => {
  output = `${output}${chunk}`.slice(-8000);
});
child.stderr?.on("data", (chunk) => {
  output = `${output}${chunk}`.slice(-8000);
});

function terminate() {
  try {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  } catch {
    // Best effort; CI runners are disposable.
  }
}

const deadline = Date.now() + 90_000;
let sawExit = false;
child.once("exit", () => {
  sawExit = true;
});
while (Date.now() < deadline) {
  if (existsSync(reportPath)) break;
  if (sawExit) break;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
}
try {
  if (!existsSync(reportPath)) {
    // The app dying without a report is still fail-closed evidence only if no
    // plaintext remnant exists; otherwise it is inconclusive and must fail.
    if (existsSync(join(home, "modus", ".storage-key"))) {
      fail("app died without report AND left a plaintext storage-key remnant", output);
    }
    console.log("packaged-security-probe-negative=pass outcome=no-report-no-plaintext (app refused to run without keychain)");
    process.exit(0);
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (report.outcome === "pass") {
    fail("probe PASSED without any secret-service on the bus — keychain boundary broken", output);
  }
  if (report.plaintextKeyAbsent !== true) {
    fail("plaintext .storage-key remnant exists after keychainless run", output);
  }
  if (report.roundTrip === true) {
    fail("encryption round-trip succeeded without a secret service", output);
  }
  console.log(
    `packaged-security-probe-negative=pass outcome=${String(report.outcome)} plaintext=absent roundtrip=false (product fails closed without secret-service)`,
  );
} finally {
  terminate();
  rmSync(home, { recursive: true, force: true });
}
