import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import {
  command,
  parseArgs,
  parseContainerState,
  runnerShellCommand,
} from "./probe-rev003-kiri-evidence.mjs";

const source = readFileSync(new URL("./probe-rev003-kiri-evidence.mjs", import.meta.url), "utf8");
const workflow = readFileSync(
  new URL("../../../.github/workflows/kiri-reviewer-proof.yml", import.meta.url),
  "utf8",
);
const profile = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev003-evidence-profile.json", import.meta.url),
    "utf8",
  ),
);

test("REV-003 Kiri harness requires a safe outer run identity", () => {
  expect(
    parseArgs([
      "--run-id",
      "gh-1-linux",
      "--attempt-id",
      "attempt-1",
      "--output",
      "out.json",
      "--kiri-path",
      "/Users/runner/Applications/Kiri.app/Contents/MacOS/kiri",
    ]),
  ).toMatchObject({
    runId: "gh-1-linux",
    attemptId: "attempt-1",
    output: "out.json",
    kiriPath: "/Users/runner/Applications/Kiri.app/Contents/MacOS/kiri",
  });
  expect(() => parseArgs([])).toThrow("missing required --run-id");
  expect(() => parseArgs(["--run-id", "bad name"])).toThrow("unsafe characters");
  expect(() => parseArgs(["--run-id", "ok", "--attempt-id", "../bad"])).toThrow(
    "unsafe characters",
  );
});

test("container state parsing only accepts terminal or running states", () => {
  expect(parseContainerState("false|0\n")).toEqual({ running: false, exitCode: 0 });
  expect(parseContainerState("false|1\n")).toEqual({ running: false, exitCode: 1 });
  expect(parseContainerState("true|0\n")).toEqual({ running: true, exitCode: 0 });
  expect(parseContainerState("missing\n")).toBeNull();
  expect(parseContainerState("false|abc\n")).toBeNull();
});

test("runner command carries only outer measured provenance and enforces validation", () => {
  const command = runnerShellCommand({
    runId: "run'quoted",
    attemptId: "attempt-1",
    imageDigest: `sha256:${"a".repeat(64)}`,
    kiriVersion: "0.3.0",
  });
  expect(command).toContain("node /opt/persona/rev003-runner.mjs");
  expect(command).toContain("--network-policy none");
  expect(command).toContain("run'\"'\"'quoted");
  expect(command).toContain(
    "&& node /opt/persona/validate-rev003-evidence.mjs /evidence/manifest.json --root /evidence",
  );
});

test("harness uses pinned profile image, isolation, export-before-removal and fail-closed outcome", () => {
  expect(profile.praxisEvidenceImage.ociImageReference).toBe(
    `${profile.praxisEvidenceImage.ociImageRepository}@${profile.praxisEvidenceImage.ociImageDigest}`,
  );
  expect(source).toContain("rev003-evidence-profile.json");
  expect(source).not.toContain(profile.praxisEvidenceImage.ociImageDigest);
  for (const required of [
    '"--network",\n        "none"',
    '"--read-only"',
    '"--cap-drop",\n        "ALL"',
    '"--security-opt",\n        "no-new-privileges:true"',
    '"--user",\n        "1000:1000"',
    '"/tmp:rw,nosuid,nodev,size=128m,mode=1777"',
    "type=volume,source=${volumeName},target=/evidence",
    '["cp", `${containerName}:/evidence/.`, evidenceRoot]',
    "validateRev003EvidenceManifest(manifest, { artifactRoot: evidenceRoot })",
    'report.outcome = "rev003-browser-media-pass"',
    "observedExit === 0",
    "hostValidation?.valid === true",
  ]) {
    expect(source).toContain(required);
  }
  expect(source.indexOf('["cp", `${containerName}:/evidence/.`, evidenceRoot]')).toBeLessThan(
    source.indexOf("} finally {"),
  );
  expect(source.indexOf("} finally {")).toBeLessThan(
    source.indexOf('["rm", "-f", containerName], 30_000'),
  );
});

test("command records timeout, signal and empty output explicitly", async () => {
  const result = await command(process.execPath, ["-e", "setTimeout(() => {}, 2000)"], 50);
  expect(result).toMatchObject({
    ok: false,
    status: null,
    timeoutMs: 50,
    timedOut: true,
    killed: true,
    signal: "SIGTERM",
    stdout: "",
    stderr: "",
  });
});

test("REV-003 report records the requested isolation profile and command observability", () => {
  for (const required of [
    "requestedEvidenceContainerIsolation",
    'network: "none"',
    "readOnlyRootFilesystem: true",
    'capDrop: ["ALL"]',
    'securityOpt: ["no-new-privileges:true"]',
    'user: "1000:1000"',
    "containerCreateTimeoutMs",
    "timeoutMs: result.timeoutMs",
    "timedOut: result.timedOut",
    "signal: result.signal",
    "timedOut: removeVolume.timedOut",
    "signal: removeVolume.signal",
  ]) {
    expect(source).toContain(required);
  }
});

test("encoding warmup diagnostic is explicit and precedes the pinned proof", () => {
  const shell = runnerShellCommand({
    runId: "run-1",
    attemptId: "attempt-1",
    imageDigest: `sha256:${"a".repeat(64)}`,
    kiriVersion: "0.3.0",
    experiment: "encoding-warmup",
  });
  expect(shell.indexOf("encoding-warmup")).toBeLessThan(shell.indexOf("rev003-runner.mjs"));
  expect(shell).toContain("record start /tmp/rev003-encoding-warmup.webm about:blank");
  expect(shell).toContain("--fps 30");
  expect(
    parseArgs(["--run-id", "run-1", "--attempt-id", "attempt-1", "--experiment", "encoding-warmup"])
      .experiment,
  ).toBe("encoding-warmup");
  expect(source).toContain("diagnosticExperiment");
  expect(source).toContain('variantOrder: ["baseline", "defective"]');
  expect(source).toContain("non-equivalent to the standard Linux profile");
  expect(workflow).toContain("--experiment encoding-warmup");
});

test("workflow executes REV-003 only after runtime pass and uploads per-platform evidence", () => {
  const bootstrapIndex = workflow.indexOf("Run REV-002 Kiri bootstrap proof");
  const rev003Index = workflow.indexOf("Run REV-003 browser/media proof on Kiri");
  const uploadIndex = workflow.indexOf("Upload REV-003 browser/media evidence");
  expect(bootstrapIndex).toBeGreaterThanOrEqual(0);
  expect(rev003Index).toBeGreaterThan(bootstrapIndex);
  expect(uploadIndex).toBeGreaterThan(rev003Index);
  expect(workflow).toContain("apps/desktop/scripts/probe-rev003-kiri-evidence.mjs");
  expect(workflow).toContain("docs/super-reviewer/rev003-evidence-profile.json");
  expect(workflow).toContain("rev003-evidence-linux-x64/**");
  expect(workflow).toContain("kiri-rev003-linux-x64-evidence");

  const macosJobIndex = workflow.indexOf("macos-x64:");
  const macosBootstrapIndex = workflow.indexOf(
    "--output kiri-rev002-macos-x64.json",
    macosJobIndex,
  );
  const macosFfprobeIndex = workflow.indexOf("brew install ffmpeg", macosJobIndex);
  const macosRev003Index = workflow.indexOf("--output kiri-rev003-macos-x64.json", macosJobIndex);
  const macosUploadIndex = workflow.indexOf("kiri-rev003-macos-x64-evidence", macosJobIndex);
  expect(macosBootstrapIndex).toBeGreaterThan(macosJobIndex);
  expect(macosFfprobeIndex).toBeGreaterThan(macosBootstrapIndex);
  expect(macosRev003Index).toBeGreaterThan(macosFfprobeIndex);
  expect(macosUploadIndex).toBeGreaterThan(macosRev003Index);
  expect(workflow).toContain("rev003-evidence-macos-x64/**");
  expect(workflow).toContain('--kiri-path "$HOME/Applications/Kiri.app/Contents/MacOS/kiri"');
  expect(workflow).not.toContain("REV-003 está homologada");
});

test("macOS REV-003 harness path is explicit and other platforms stay fail-closed", () => {
  expect(source).toContain('process.platform !== "linux" && process.platform !== "darwin"');
  expect(source).toContain("missing required --kiri-path on macOS runners");
  expect(source).toContain("command(args.kiriPath, argsForKiri, timeout)");
  expect(source).toContain('"KIRI_SOCKET=/run/kiri/docker.sock"');
  expect(source).toContain("macos");
  expect(source).toContain("broader cross-platform support are not claimed");
  expect(source).not.toContain(
    "REV-003 Kiri evidence harness currently runs only on Linux runners",
  );
});
