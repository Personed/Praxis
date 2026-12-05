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

function sec12Report({
  scenarios = 2,
  workers = scenarios,
  labels = scenarios,
  enforced = true,
} = {}) {
  return {
    outcome: "pass",
    cgroupSelf: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/probe.scope/seed",
    delegatedRoot: root,
    delegatedSubtreeControl: "cpu memory pids",
    scenarios: Array.from({ length: scenarios }, (_, index) => ({
      scenario: `scenario-${index}`,
      bootstrap: "pass",
    })),
    probes: Object.fromEntries(
      Array.from({ length: scenarios }, (_, index) => [`probe-${index}`, { enforced }]),
    ),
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

test("sec12 validator derives cardinality dynamically from scenarios", () => {
  const output = runValidator([
    "--mode",
    "sec12",
    "--report",
    writeReport(sec12Report({ scenarios: 2 })),
    "--expected-root",
    root,
  ]);
  expect(output).toContain("workers=2 labels=2 scenarios=2");
});

test("sec12 validator rejects worker/scenario cardinality mismatch", () => {
  expect(() =>
    runValidator([
      "--mode",
      "sec12",
      "--report",
      writeReport(sec12Report({ scenarios: 2, workers: 3, labels: 3 })),
      "--expected-root",
      root,
    ]),
  ).toThrow();
});

test("sec12 validator rejects any non-enforced probe without hardcoded names", () => {
  expect(() =>
    runValidator([
      "--mode",
      "sec12",
      "--report",
      writeReport(sec12Report({ enforced: false })),
      "--expected-root",
      root,
    ]),
  ).toThrow();
});
