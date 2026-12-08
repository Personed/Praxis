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
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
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
// libdbus falls back to `$XDG_RUNTIME_DIR/bus` when DBUS_SESSION_BUS_ADDRESS is
// absent, and the GitHub runner user owns exactly such a live session bus —
// so the child must get BOTH an explicitly disabled bus address AND an empty
// runtime dir (0700), otherwise the gnome-keyring service file stays activatable.
const fakeRuntimeDir = join(home, ".runtime");
mkdirSync(fakeRuntimeDir, { recursive: true, mode: 0o700 });
const env = { ...process.env };
env.DBUS_SESSION_BUS_ADDRESS = "disabled:";
env.XDG_RUNTIME_DIR = fakeRuntimeDir;
env.MODUS_PACKAGED_SECURITY_PROBE = "1";
env.XDG_CONFIG_HOME = home;
env.XDG_DATA_HOME = join(home, ".local", "share");
env.XDG_CACHE_HOME = join(home, ".cache");
env.HOME = home;
console.log(
  "negative control premise: DBUS_SESSION_BUS_ADDRESS=disabled: and XDG_RUNTIME_DIR=<empty 0700>; org.freedesktop.secrets unreachable and not activatable",
);

// Factual negative witness BEFORE the launch: with the exact child env, a
// session-bus connection attempt MUST fail. If dbus-send manages to connect,
// the premise is broken and the control cannot prove anything.
const witness = spawnSync(
  "dbus-send",
  [
    "--session",
    "--print-reply",
    "--dest=org.freedesktop.DBus",
    "/",
    "org.freedesktop.DBus.ListNames",
  ],
  { env, timeout: 10_000, encoding: "utf8" },
);
if (witness.error) {
  fail(
    `witness inconclusive: dbus-send could not execute (${witness.error.message}) — no evidence either way`,
  );
}
const witnessConnected = witness.status === 0;
console.log(
  `negative witness: dbus-send ListNames with child env => ${witnessConnected ? "CONNECTED (premise broken)" : "refused/failed as required"}${witness.stderr ? ` (${witness.stderr.trim().split("\n")[0]})` : ""}`,
);
if (witnessConnected) {
  fail(
    "premise broken: session bus is reachable with the child environment; the control cannot prove keychain unavailability",
  );
}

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
    fail(
      "timeout: app neither exited nor wrote a report within 90s — no evidence of keychain refusal",
      output,
    );
  }
  if (!existsSync(reportPath)) {
    fail(
      "app exited without writing a probe report — no positive evidence of keychain fail-closed refusal",
      output,
    );
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (report.outcome === "pass") {
    fail("probe PASSED without any reachable secret-service — keychain boundary broken", output);
  }
  if (report.outcome !== "failed") {
    fail(
      `unexpected report outcome ${String(report.outcome)} (expected explicit "failed")`,
      output,
    );
  }
  if (report.encryptionAvailable === true) {
    fail("encryption reported available without a secret service", output);
  }
  if (report.roundTrip === true) {
    fail("encryption round-trip succeeded without a secret service", output);
  }
  if (report.failureCode !== "keychain_unavailable") {
    fail(
      `failureCode=${String(report.failureCode)}, expected keychain_unavailable — classification did not survive to the probe report`,
      output,
    );
  }
  const plaintextKeys = findPlaintextKeys(home);
  if (report.plaintextKeyAbsent !== true || plaintextKeys.length > 0) {
    fail(
      `plaintext .storage-key remnant found: report=${String(report.plaintextKeyAbsent)} sweep=[${plaintextKeys.join(", ")}]`,
      output,
    );
  }
  // N2b: outcome=failed for ANY reason (CSP, display, whatever) is not proof of
  // a keychain refusal — the report must carry the classified failure reason
  // (probe writes `failure` on the error path) matching keychain/secret-service,
  // or the child log must carry the keychain-unavailable error line.
  const reportFailure = typeof report.failure === "string" ? report.failure : "";
  // Accepted keychain-specific failure shapes (anything else = control fails):
  //  - explicit keychain/secret-service naming ("OS keychain reverse-RPC backend is unavailable")
  //  - the platform secure-storage layer failing over D-Bus, which IS the
  //    secret-service transport on Linux ("Platform secure storage failure: DBus error...")
  //    — but only when BOTH the secure-storage prefix AND a DBus/secret-service
  //    transport mention are present, so a generic crash never matches.
  const keychainPattern = /keychain|secret.?service|org\.freedesktop\.secrets|reverse-RPC backend/i;
  const secureStorageDbusPattern = /platform secure storage failure/i;
  const dbusTransportPattern = /dbus|secret.?service|org\.freedesktop/i;
  // report.failure is a single probe-authored string: both patterns anywhere
  // in it is correct. The log is multi-line, so the composite shape must
  // match within ONE line — otherwise an unrelated boot-time dbus line and a
  // secure-storage line from a different cause would vacuously satisfy it.
  const isKeychainSpecific = (text) =>
    keychainPattern.test(text) ||
    (secureStorageDbusPattern.test(text) && dbusTransportPattern.test(text));
  const isKeychainLogLine = (line) =>
    keychainPattern.test(line) ||
    (secureStorageDbusPattern.test(line) && dbusTransportPattern.test(line));
  if (
    !/start or unlock the Secret Service keyring/i.test(reportFailure) ||
    !/did not fall back to plaintext/i.test(reportFailure)
  ) {
    fail(
      `keychain failure lacks actionable user guidance/no-plaintext assurance — report.failure=${JSON.stringify(reportFailure)}`,
      output,
    );
  }
  const reportKeychain = isKeychainSpecific(reportFailure);
  const logKeychain = output.split("\n").some(isKeychainLogLine);
  if (!reportKeychain && !logKeychain) {
    fail(
      `outcome=failed but no keychain/secret-service failure reason — report.failure=${JSON.stringify(reportFailure)} — the failure cause is not proven keychain-specific`,
      output,
    );
  }
  console.log(
    `packaged-security-probe-negative=pass outcome=failed reason=${JSON.stringify(reportFailure) || "log-line"} encryptionAvailable=${String(report.encryptionAvailable)} plaintext=absent(home-sweep) roundtrip=false (product fails closed specifically on keychain unavailability)`,
  );
} finally {
  terminate();
  rmSync(home, { recursive: true, force: true });
}
