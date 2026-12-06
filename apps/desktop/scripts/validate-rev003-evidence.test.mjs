import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { validateRev003EvidenceManifest } from "./validate-rev003-evidence.mjs";

function artifact(runId, attemptId, extra = {}) {
  return {
    path: "evidence/item.bin",
    sha256: "a".repeat(64),
    bytes: 128,
    runId,
    attemptId,
    ...extra,
  };
}

function validManifest() {
  const runId = "run-1";
  const attemptId = "attempt-1";
  const variant = (name, outcome) => ({
    name,
    expectedOutcome: outcome,
    observedOutcome: outcome,
    assertions: [
      { id: "initial-write", outcome: "pass" },
      { id: "persistence-after-reload", outcome: name === "baseline" ? "pass" : "fail" },
      { id: "interaction-checkpoint", outcome: "pass" },
    ],
    ...(name === "defective" ? { defectDetection: { detected: true } } : {}),
    artifacts: [
      artifact(runId, attemptId, { kind: "screenshot", path: `${name}/final.png` }),
      artifact(runId, attemptId, {
        kind: "video",
        path: `${name}/video.webm`,
        finalized: true,
        includesFinalCheckpoint: true,
        playableVerified: true,
        playbackProbe: { ok: true, duration: 2.2 },
      }),
      artifact(runId, attemptId, { kind: "trace", path: `${name}/trace.zip`, sameExecution: true }),
      artifact(runId, attemptId, { kind: "report", path: `${name}/report.json` }),
    ],
  });
  return {
    schemaVersion: 2,
    runId,
    attemptId,
    fixture: "persistence-after-reload",
    assertionContract: {
      persistenceKey: "rev003.persistence",
      persistenceValue: "rev003-ok",
      interaction: {
        expectedCount: "2",
        expectedNote: "rev003-video-interaction",
        expectedConfirmed: "true",
        minimumVideoSeconds: 2,
      },
    },
    export: { completedBeforeContainerRemoval: true },
    environment: {
      os: "linux",
      arch: "x86_64",
      kiriVersion: "0.3.0",
      imageDigest: `sha256:${"b".repeat(64)}`,
      chromium: "system",
      agentBrowser: "0.39.4",
      networkPolicy: "none",
      browserArgs: "--no-sandbox,--disable-dev-shm-usage",
      effectiveUser: "1000:1000",
      sharedMemory: "tmpfs 64M",
    },
    variants: [variant("baseline", "pass"), variant("defective", "fail")],
  };
}

function testVideoBuffer(path) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=white:s=320x180:d=2.2:r=10",
      "-c:v",
      "libvpx",
      "-pix_fmt",
      "yuv420p",
      "-an",
      path,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
}

function reportFor(name, outcome) {
  const mode = name === "baseline" ? "normal" : "corrupt-on-read";
  const correctValue = "rev003-ok";
  const reloadValue = name === "baseline" ? correctValue : `${correctValue}-corrupted`;
  const firstLoad = { state: "written", value: correctValue, mode };
  const afterReload = { state: "reloaded", value: reloadValue, mode };
  const finalCheckpoint = {
    state: "reloaded",
    value: reloadValue,
    mode,
    interactionCount: "2",
    note: "rev003-video-interaction",
    confirmed: "true",
  };
  const pass = (value) => (value ? "pass" : "fail");
  const assertions = [
    { id: "initial-write", outcome: pass(true) },
    { id: "persistence-after-reload", outcome: pass(reloadValue === correctValue) },
    { id: "interaction-checkpoint", outcome: pass(true) },
  ];
  return {
    schemaVersion: 2,
    runId: "run-1",
    attemptId: "attempt-1",
    variant: name,
    mode,
    expectedOutcome: outcome,
    observedOutcome: outcome,
    assertions,
    observations: { firstLoad, afterReload, finalCheckpoint },
  };
}

function writeManifestArtifacts(root, manifest) {
  for (const variant of manifest.variants) {
    for (const item of variant.artifacts) {
      let content = Buffer.from(`${variant.name}/${item.kind}\n`);
      if (item.kind === "report")
        content = Buffer.from(JSON.stringify(reportFor(variant.name, variant.observedOutcome)));
      if (item.kind === "trace")
        content = Buffer.from(JSON.stringify({ traceEvents: [{ name: "test" }] }));
      const fullPath = join(root, item.path);
      mkdirSync(dirname(fullPath), { recursive: true });
      if (item.kind === "video") {
        testVideoBuffer(fullPath);
        content = readFileSync(fullPath);
      } else {
        writeFileSync(fullPath, content);
      }
      item.sha256 = createHash("sha256").update(content).digest("hex");
      item.bytes = content.length;
    }
  }
}

test("accepts a complete same-execution REV-003 evidence manifest", () => {
  expect(validateRev003EvidenceManifest(validManifest())).toEqual({ valid: true, errors: [] });
});

test("requires the defective variant to run and detect its defect", () => {
  const missing = validManifest();
  missing.variants = missing.variants.filter((variant) => variant.name === "baseline");
  expect(validateRev003EvidenceManifest(missing).errors.join("\n")).toContain(
    "defective variant missing",
  );

  const undetected = validManifest();
  undetected.variants[1].defectDetection.detected = false;
  expect(validateRev003EvidenceManifest(undetected).errors.join("\n")).toContain(
    "defective variant must record detected defect",
  );
});

test("rejects unfinalized video and cross-execution trace evidence", () => {
  const manifest = validManifest();
  manifest.variants[0].artifacts.find((item) => item.kind === "video").finalized = false;
  manifest.variants[0].artifacts.find((item) => item.kind === "trace").sameExecution = false;
  const errors = validateRev003EvidenceManifest(manifest).errors.join("\n");
  expect(errors).toContain("baseline/video: not finalized");
  expect(errors).toContain("baseline/trace: must correspond to the same execution");
});

test("requires export before removal and digest-pinned environment evidence", () => {
  const manifest = validManifest();
  manifest.export.completedBeforeContainerRemoval = false;
  manifest.environment.imageDigest = "node:24-bookworm-slim";
  const errors = validateRev003EvidenceManifest(manifest).errors.join("\n");
  expect(errors).toContain("export must complete before container removal");
  expect(errors).toContain("environment.imageDigest must be an OCI sha256 digest");
});

test("re-measures artifact hashes and sizes when an evidence root is supplied", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);
  expect(validateRev003EvidenceManifest(manifest, { artifactRoot: root })).toEqual({
    valid: true,
    errors: [],
  });
  expect(validateRev003EvidenceManifest(manifest, { artifactRoot: `${root}/` })).toEqual({
    valid: true,
    errors: [],
  });

  manifest.variants[0].artifacts[0].sha256 = "0".repeat(64);
  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("measured hash/size do not match manifest");
});

test("host-side validation recomputes assertions from report observations", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);
  const reportPath = join(root, "baseline", "report.json");
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  report.assertions.find((assertion) => assertion.id === "persistence-after-reload").outcome =
    "fail";
  writeFileSync(reportPath, JSON.stringify(report));
  const artifact = manifest.variants[0].artifacts.find((item) => item.kind === "report");
  const content = readFileSync(reportPath);
  artifact.sha256 = createHash("sha256").update(content).digest("hex");
  artifact.bytes = content.length;

  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("host recomputation is pass");
});

test("rejects evidence paths outside the artifact root", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const manifest = validManifest();
  manifest.variants[0].artifacts[0].path = "../outside.png";
  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("path must stay inside the evidence root");
});

test("resolves a symlinked evidence root before containment validation", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const linkParent = mkdtempSync(join(tmpdir(), "rev003-root-link-"));
  const linkedRoot = join(linkParent, "root");
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);
  symlinkSync(root, linkedRoot, "junction");

  expect(validateRev003EvidenceManifest(manifest, { artifactRoot: `${linkedRoot}/` })).toEqual({
    valid: true,
    errors: [],
  });
});

test("rejects an artifact symlink escaping the evidence root", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const outside = mkdtempSync(join(tmpdir(), "rev003-outside-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);

  const screenshot = manifest.variants[0].artifacts.find((item) => item.kind === "screenshot");
  screenshot.path = "baseline/linked-final.png";
  const outsidePath = join(outside, "linked-final.png");
  writeFileSync(outsidePath, Buffer.from("baseline/screenshot\n"));
  symlinkSync(outsidePath, join(root, screenshot.path));

  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("baseline/screenshot: path escapes the evidence root through a symlink");
});

test("rejects an intermediate symlink escaping the evidence root", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const outside = mkdtempSync(join(tmpdir(), "rev003-outside-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);

  const screenshot = manifest.variants[0].artifacts.find((item) => item.kind === "screenshot");
  screenshot.path = "baseline/linked/final.png";
  writeFileSync(join(outside, "final.png"), Buffer.from("baseline/screenshot\n"));
  symlinkSync(outside, join(root, "baseline", "linked"));

  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("baseline/screenshot: path escapes the evidence root through a symlink");
});

test("treats a broken artifact symlink as a missing file", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);

  const screenshot = manifest.variants[0].artifacts.find((item) => item.kind === "screenshot");
  screenshot.path = "baseline/broken.png";
  symlinkSync(join(root, "does-not-exist.png"), join(root, screenshot.path));

  expect(
    validateRev003EvidenceManifest(manifest, { artifactRoot: root }).errors.join("\n"),
  ).toContain("baseline/screenshot: artifact file missing");
});

test("accepts an artifact symlink whose target remains inside the evidence root", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-evidence-"));
  const manifest = validManifest();
  writeManifestArtifacts(root, manifest);

  const screenshot = manifest.variants[0].artifacts.find((item) => item.kind === "screenshot");
  const linkedPath = "baseline/linked-inside.png";
  symlinkSync(join(root, screenshot.path), join(root, linkedPath));
  screenshot.path = linkedPath;

  expect(validateRev003EvidenceManifest(manifest, { artifactRoot: root })).toEqual({
    valid: true,
    errors: [],
  });
});
