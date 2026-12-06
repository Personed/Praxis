import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  findDmgMountPoint,
  hostArchitecture,
  parseWindowsPackageSignature,
  platformKey,
  recordProbeCommand,
  selectArtifact,
  validatesMeasuredArtifactEvidence,
  windowsFirstRunRequired,
} from "./probe-kiri-bootstrap.mjs";

const matrix = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/kiri-compatibility-matrix.json", import.meta.url),
    "utf8",
  ),
);
const source = readFileSync(new URL("./probe-kiri-bootstrap.mjs", import.meta.url), "utf8");

test("host platform and architecture mapping match the REV-002 matrix", () => {
  expect(hostArchitecture("x64")).toBe("x86_64");
  expect(hostArchitecture("arm64")).toBe("aarch64");
  expect(platformKey("darwin")).toBe("macos");
  expect(platformKey("win32")).toBe("windows");
  expect(platformKey("linux")).toBe("linux");
});

test("probe selects exact pinned artifacts without inventing platform packages", () => {
  expect(selectArtifact(matrix, "windows", "x86_64").package).toBe("Kiri-0.3.0-x86_64.msi");
  expect(selectArtifact(matrix, "macos", "aarch64").package).toBe("Kiri-0.3.0-arm64.dmg");
  expect(selectArtifact(matrix, "linux", "x86_64", "deb").package).toBe("kiri_0.3.0_amd64.deb");
  expect(selectArtifact(matrix, "linux", "aarch64", "rpm").package).toBe(
    "kiri-0.3.0-1.aarch64.rpm",
  );
  expect(() => selectArtifact(matrix, "linux", "x86_64", "apk")).toThrow("no pinned Kiri artifact");
});

test("evidence validator requires SHA-256 measured during the run", () => {
  const valid = {
    artifact: {
      sha256Expected: "a".repeat(64),
      sha256Measured: "a".repeat(64),
      hashVerified: true,
    },
  };
  expect(validatesMeasuredArtifactEvidence(valid)).toBe(true);
  expect(
    validatesMeasuredArtifactEvidence({
      artifact: { sha256Expected: "a".repeat(64), sha256Measured: null, hashVerified: true },
    }),
  ).toBe(false);
  expect(
    validatesMeasuredArtifactEvidence({
      artifact: {
        sha256Expected: "a".repeat(64),
        sha256Measured: "b".repeat(64),
        hashVerified: false,
      },
    }),
  ).toBe(false);
});

test("probe cannot pass on doctor, info, socket or package installation alone", () => {
  expect(source).toContain("sha256Measured: measured");
  expect(source).toContain("report.capabilities.containerCreate === true");
  expect(source).toContain("report.capabilities.volumeFileRoundTrip === true");
  expect(source).toContain("report.capabilities.networkAttach === true");
  expect(source).toContain('report.outcome = corePass ? "pass-candidate" : "failed"');
  expect(source).not.toContain('report.outcome = "pass";\n\n    const [doctor');
  expect(source).toContain('markSmokeFailure("container-create", create)');
});

test("probe records platform signature evidence and does not overwrite an existing macOS app", () => {
  expect(source).toContain("Get-AuthenticodeSignature");
  expect(source).toContain("codesign");
  expect(source).toContain("spctl");
  expect(source).toContain("target already exists; not overwritten");
  expect(source).toContain("sha256-pinned-rpm-signature-not-required-by-persona");
});

test("finds the mount point for the Intel DMG whose volume name contains spaces", () => {
  const partition = "/dev/disk2          \tGUID_partition_scheme          \t";
  const volume = "/dev/disk2s1        \tApple_HFS                      \t/Volumes/Kiri for Intel";
  expect(findDmgMountPoint(`${partition}\n${volume}\n`)).toBe("/Volumes/Kiri for Intel");
  expect(findDmgMountPoint(`${partition}\n`)).toBeUndefined();
});

test("recognizes the Windows first-run blocker from the failed engine start", () => {
  const stderr = "kiri: Kiri isn't set up yet. Open Kiri from the Start menu first\n";
  expect(windowsFirstRunRequired({ ok: false, stderr })).toBe(true);
  expect(windowsFirstRunRequired({ ok: true, stderr })).toBe(false);
  expect(windowsFirstRunRequired({ ok: false, stderr: "Kiri pipe is not available" })).toBe(false);
});

test("the probe journal preserves observed command results instead of promises", async () => {
  const commands = [];
  const result = { command: "powershell.exe", ok: false, status: 1, stderr: "inspection failed" };
  const pending = Promise.withResolvers();
  const recorded = recordProbeCommand(commands, pending.promise);
  expect(commands).toEqual([]);
  pending.resolve(result);
  await expect(recorded).resolves.toEqual(result);
  expect(JSON.parse(JSON.stringify(commands))).toEqual([result]);
});

test("Windows signature evidence distinguishes a valid or unsigned MSI from unavailable inspection", () => {
  expect(
    parseWindowsPackageSignature({ ok: true, stdout: '{"status":"Valid","signer":"CN=Signer"}' }),
  ).toEqual({
    status: "Valid",
    signer: "CN=Signer",
  });
  expect(
    parseWindowsPackageSignature({ ok: true, stdout: '{"status":"NotSigned","signer":null}' }),
  ).toEqual({
    status: "NotSigned",
    signer: null,
  });
  const unknown = { status: "unknown", signer: null };
  expect(parseWindowsPackageSignature({ ok: true, stdout: "" })).toEqual(unknown);
  expect(
    parseWindowsPackageSignature({ ok: false, stdout: '{"status":"Valid","signer":"CN=Signer"}' }),
  ).toEqual(unknown);
});

test("manual Kiri proof workflow covers initial hosted platforms and always uploads reports", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/kiri-reviewer-proof.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain("inputs.authorization == 'RUN_KIRI_REV002_PROOF'");
  for (const job of ["linux-deb", "windows", "macos-x64", "macos-arm64"]) {
    expect(workflow).toContain(`${job}:`);
  }
  expect(workflow).toContain("runner: ubuntu-24.04-arm");
  expect(workflow).toContain("runner: windows-11-arm");
  expect(workflow).toContain("runs-on: macos-15-intel");
  expect(workflow).toContain("runs-on: macos-15\n");
  expect(workflow.match(/if: always\(\)/g)?.length).toBe(6);
  expect(workflow).toContain("name: kiri-rev003-linux-x64-evidence");
  expect(workflow).toContain("name: kiri-rev003-macos-x64-evidence");
  expect(workflow).toContain("probe-kiri-bootstrap.mjs --output");
  expect(workflow).not.toContain("sha256Measured: artifact.sha256");
});

test("architecture mismatch fails closed before install or Kiri commands", () => {
  const directory = mkdtempSync(join(tmpdir(), "kiri-probe-test-"));
  try {
    const output = join(directory, "report.json");
    const wrongArch = hostArchitecture() === "aarch64" ? "x86_64" : "aarch64";
    const run = spawnSync(
      process.execPath,
      [
        new URL("./probe-kiri-bootstrap.mjs", import.meta.url).pathname,
        "--output",
        output,
        "--kiri-path",
        process.execPath,
        "--expect-arch",
        wrongArch,
        "--run-id",
        "arch-mismatch-test",
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    const report = JSON.parse(readFileSync(output, "utf8"));
    expect(report.outcome).toBe("blocked");
    expect(report.blockerClass).toBe("runner-architecture-mismatch");
    expect(report.commands).toEqual([]);
    expect(report.capabilities.packageInstall).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
