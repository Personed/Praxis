#!/usr/bin/env node
/**
 * Negative control for the Linux packaged security probe: runs the SAME probe
 * mode of the packaged app with the secret-service UNREACHABLE — the child
 * receives no DBUS_SESSION_BUS_ADDRESS at all, so no D-Bus activation of
 * org.freedesktop.secrets can ever happen (this is stronger than a bare
 * dbus-run-session, where the installed gnome-keyring service file would be
 * auto-activated on first use and silently invalidate the control).
 *
 * PASS requires POSITIVE evidence that the product failed closed:
 *   - the probe report exists with outcome="failed",
 *   - encryptionAvailable is not true, roundTrip is not true,
 *   - plaintextKeyAbsent is true AND a recursive sweep of the isolated HOME
 *     finds no `.storage-key` file anywhere.
 * Absence of the report, timeout, or a passing probe = control FAILURE: a
 * crash for unrelated reasons is not evidence of a keychain refusal.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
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

function findPlaintextKeys(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (entry === ".storage-key") {
        found.push(full);
        continue;
      }
      try {
        if (statSync(full).isDirectory()) walk(full);
      } catch {
        // Unreadable entries are not plaintext keys.
      }
    }
  };
  walk(root);
  return found;
}

const home = mkdtempSync(join(tmpdir(), "modus-security-probe-negative-"));
const reportPath = join(home, "modus", "packaged-security-probe.json");
const env = { ...process.env };
delete env.DBUS_SESSION_BUS_ADDRESS;
env.MODUS_PACKAGED_SECURITY_PROBE = "1";
env.XDG_CONFIG_HOME = home;
env.XDG_DATA_HOME = join(home, ".local", "share");
env.XDG_CACHE_HOME = join(home, ".cache");
env.HOME = home;
console.log("negative control premise: child environment has NO DBUS_SESSION_BUS_ADDRESS; org.freedesktop.secrets is unreachable and cannot be activated");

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
let timedOut = false;
while (Date.now() < deadline) {
  if (existsSync(reportPath)) break;
  if (sawExit) break;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
}
if (!existsSync(reportPath) && !sawExit) timedOut = true;
try {
  if (timedOut) {
    fail("timeout: app neither exited nor wrote a report within 90s — no evidence of keychain refusal", output);
  }
  if (!existsSync(reportPath)) {
    fail("app exited without writing a probe report — no positive evidence of keychain fail-closed refusal", output);
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (report.outcome === "pass") {
    fail("probe PASSED without any reachable secret-service — keychain boundary broken", output);
  }
  if (report.outcome !== "failed") {
    fail(`unexpected report outcome ${String(report.outcome)} (expected explicit "failed")`, output);
  }
  if (report.encryptionAvailable === true) {
    fail("encryption reported available without a secret service", output);
  }
  if (report.roundTrip === true) {
    fail("encryption round-trip succeeded without a secret service", output);
  }
  const plaintextKeys = findPlaintextKeys(home);
  if (report.plaintextKeyAbsent !== true || plaintextKeys.length > 0) {
    fail(`plaintext .storage-key remnant found: report=${String(report.plaintextKeyAbsent)} sweep=[${plaintextKeys.join(", ")}]`, output);
  }
  const keychainEvidence = output.match(/keychain|secret.?service|org\.freedesktop\.secrets|safeStorage|encryption/i);
  console.log(
    `packaged-security-probe-negative=pass outcome=failed encryptionAvailable=${String(report.encryptionAvailable)} plaintext=absent(home-sweep) roundtrip=false log-evidence=${keychainEvidence ? "present" : "none-required"} (product fails closed without a reachable secret-service)`,
  );
} finally {
  terminate();
  rmSync(home, { recursive: true, force: true });
}
