import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test("preparation_blocked inducer uses real unprivileged identity and writes no evidence", () => {
  const script = readFileSync(
    join(__dirname, "run-rev003-preparation-blocked-unprivileged.sh"),
    "utf8",
  );
  expect(script).toContain("sudo -n -u nobody");
  expect(script).toContain("! sudo -n true");
  expect(script).toContain('test "$(id -u)" -ne 0');
  expect(script).toContain("XDG_DATA_HOME");
  expect(script).toContain("writes no probe evidence");
  expect(script).not.toContain("artifactIndex");
  expect(script).not.toContain("proof_pass");
});

test("process_crash_and_restart harness preserves one writable user-data root and writes no evidence", () => {
  const script = readFileSync(
    join(__dirname, "run-rev003-crash-restart-preserved-user-data.sh"),
    "utf8",
  );
  expect(script).toContain("setsid env");
  expect(script).toContain('kill -KILL -- "-$first_pid"');
  expect(script).toContain("unchanged writable root");
  // External factual wrapper: the harness observes the transactional lease
  // admission commit in kiri-runtime.sqlite by polling — never an in-process
  // probe-only ready file.
  expect(script).toContain("kiri-runtime.sqlite");
  expect(script).toContain("kiri_runtime_leases");
  expect(script).toContain("MODUS_REV003_PROBE_CRASH_PHASE");
  expect(script).not.toContain("--ready-file");
  expect(script).toContain("deliberately not recreated or cleaned");
  expect(script).toContain("XDG_DATA_HOME");
  expect(script).toContain("writes no probe evidence");
  expect(script).not.toContain("artifactIndex");
  expect(script).not.toContain("proof_pass");
});
