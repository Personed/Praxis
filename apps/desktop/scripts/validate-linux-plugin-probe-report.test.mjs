import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

const validator = new URL("./validate-linux-plugin-probe-report.py", import.meta.url).pathname;
const root = "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/probe.scope";

function writeReport(report) {
  const dir = mkdtempSync(join(tmpdir(), "probe-validator-"));
  const path = join(dir, "report.json");
  writeFileSync(path, JSON.stringify(report));
  return path;
}

function normalExitStatus() {
  return { kind: "exit", code: 0, signal: null, signalName: null };
}

function sigsysExitStatus(signal = 31) {
  return { kind: "signal", code: null, signal, signalName: "SIGSYS" };
}

function sec12Report({
  workers = 4,
  labels = 4,
  enforced = true,
  errno = 13,
  fatalSignal = 31,
  includeScenarioExitStatus = true,
} = {}) {
  const normalExit = normalExitStatus();
  const sigsysExit = sigsysExitStatus(fatalSignal);
  const scenario = (name, exitStatus) => ({
    scenario: name,
    bootstrap: "pass",
    ...(includeScenarioExitStatus ? { exitStatus } : {}),
  });
  const fatalProbe = () => ({
    expected: "denied-by-sigsys",
    observed: "denied-by-sigsys",
    errno: null,
    enforced,
    workerObserved: true,
    bootstrap: "pass",
    exitStatus: sigsysExit,
  });
  const filesystemProbe = () => ({
    expected: "denied",
    observed: "denied",
    errno,
    enforced,
    workerObserved: true,
    bootstrap: "pass",
    exitStatus: normalExit,
  });
  return {
    outcome: "pass",
    cgroupSelf: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/probe.scope/seed",
    delegatedRoot: root,
    delegatedSubtreeControl: "cpu memory pids",
    scenarios: [
      scenario("filesystem", normalExit),
      scenario("socket", sigsysExit),
      scenario("exec", sigsysExit),
      scenario("mount", sigsysExit),
    ],
    probes: {
      fsReadEtcPasswd: filesystemProbe(),
      fsWriteOutsideScope: filesystemProbe(),
      socket: fatalProbe(),
      exec: fatalProbe(),
      mount: fatalProbe(),
    },
    workerCgroupPaths: Array.from(
      { length: workers },
      (_, index) => `${root}/modus-worker-100-${index}-0`,
    ),
    workerAppArmorLabels: Array.from({ length: labels }, () => "modus (unconfined)"),
  };
}

function runValidator(args) {
  return execFileSync("python3", [validator, ...args], { encoding: "utf8" });
}

function validate(report) {
  return runValidator([
    "--mode",
    "sec12",
    "--report",
    writeReport(report),
    "--expected-root",
    root,
  ]);
}

test("sec12 validator accepts serialized SIGSYS and Landlock errno evidence", () => {
  const output = validate(sec12Report());
  expect(output).toContain("workers=4 labels=4 scenarios=4");
});

test("sec12 validator rejects worker/scenario cardinality mismatch", () => {
  expect(() => validate(sec12Report({ workers: 5, labels: 5 }))).toThrow();
});

test("sec12 validator rejects any non-enforced probe", () => {
  expect(() => validate(sec12Report({ enforced: false }))).toThrow();
});

test("sec12 validator requires serialized SIGSYS in fatal scenarios", () => {
  expect(() => validate(sec12Report({ fatalSignal: 15 }))).toThrow();
  expect(() => validate(sec12Report({ includeScenarioExitStatus: false }))).toThrow();
});

test("sec12 validator requires Landlock errno attribution", () => {
  expect(() => validate(sec12Report({ errno: 22 }))).toThrow();
});

test("sec12 validator requires probe exit status to match its scenario", () => {
  const report = sec12Report();
  report.probes.mount.exitStatus = normalExitStatus();
  expect(() => validate(report)).toThrow();
});
