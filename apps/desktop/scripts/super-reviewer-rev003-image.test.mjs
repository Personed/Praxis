import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const dockerfile = readFileSync(new URL("../rev003-image/Dockerfile", import.meta.url), "utf8");
const entrypoint = readFileSync(new URL("../rev003-image/entrypoint.mjs", import.meta.url), "utf8");
const lockfile = JSON.parse(
  readFileSync(new URL("../rev003-image/package-lock.json", import.meta.url), "utf8"),
);
const profile = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev003-evidence-profile.json", import.meta.url),
    "utf8",
  ),
);

test("REV-003 evidence image profile is pinned and reproducibility-oriented", () => {
  expect(dockerfile).toContain(
    "node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f",
  );
  expect(dockerfile).toContain("http://snapshot.debian.org/archive/debian/20261201T205452Z");
  expect(dockerfile).toContain("bookworm-updates main");
  expect(dockerfile).toContain(
    "http://snapshot.debian.org/archive/debian-security/20261201T194039Z/ bookworm-security main",
  );
  expect(dockerfile).toContain("npm ci --omit=dev --ignore-scripts");
  expect(lockfile.packages["node_modules/agent-browser"].version).toBe("0.39.4");
  expect(lockfile.packages["node_modules/agent-browser"].integrity).toMatch(/^sha512-/);
  expect(profile.praxisEvidenceImage.debianPackagePins.chromium).toBe("156.0.8078.114-1~deb12u1");
  expect(profile.praxisEvidenceImage.debianPackagePins["chromium-common"]).toBe(
    "156.0.8078.114-1~deb12u1",
  );
  expect(dockerfile).not.toContain("ARG NODE_IMAGE");
  expect(dockerfile).not.toContain("ARG DEBIAN_SNAPSHOT");
  expect(dockerfile).not.toContain("ARG DEBIAN_SECURITY_SNAPSHOT");
  expect(dockerfile).toContain("apt authenticates signed InRelease metadata");
  expect(profile.praxisEvidenceImage.debianSnapshotTransport).toContain("signed InRelease");
  expect(dockerfile).toContain("WORKDIR /opt/persona");
  expect(dockerfile).toContain("HOME=/tmp/rev003-home");
});

test("REV-003 evidence image records scoped Linux repeatability without homologation", () => {
  for (const required of [
    "chromium=156.0.8078.114-1~deb12u1",
    "chromium-common=156.0.8078.114-1~deb12u1",
    "ffmpeg=7:5.1.9-0+deb12u1",
    "xvfb=2:21.1.7-3+deb12u13",
    "openbox",
    "rev003-runner.mjs",
    "validate-rev003-evidence.mjs",
    "USER 1000:1000",
    "AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage",
  ]) {
    expect(dockerfile).toContain(required);
  }
  expect(entrypoint.indexOf('start("Xvfb"')).toBeLessThan(entrypoint.indexOf('start("openbox"'));
  expect(entrypoint).toContain("children.add(command)");
  expect(entrypoint).toContain("await mkdir(process.env.HOME");
  expect(dockerfile).not.toMatch(/sudo|cap-add|privileged/);
  expect(profile.praxisEvidenceImage.status).toBe(
    "linux_x64_browser_media_schema_v2_runtime_manager_productive_stability_pass_not_homologated",
  );
  expect(profile.praxisEvidenceImage.proofStatus).toBe(
    "linux_x64_browser_media_schema_v2_runtime_manager_productive_stability_pass_not_homologated",
  );
  expect(profile.praxisEvidenceImage.proofEvidence.outcome).toBe("rev003-browser-media-pass");
  expect(profile.praxisEvidenceImage.proofEvidence.scope).toContain("not cross-platform");
  expect(profile.praxisEvidenceImage.buildSmokeWorkflow).toBe(
    ".github/workflows/rev003-evidence-image.yml",
  );
  expect(profile.praxisEvidenceImage.ociImageRepository).toBe(
    "ghcr.io/personed/praxis-rev003-evidence",
  );
  expect(profile.praxisEvidenceImage.publicationStatus).toBe(
    "published_build_smoke_passed_not_rev003_proof",
  );
  expect(profile.praxisEvidenceImage.ociImageDigest).toBe(
    "sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
  );
  expect(profile.praxisEvidenceImage.ociImageReference).toBe(
    "ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
  );
  expect(JSON.stringify(profile.praxisEvidenceImage)).not.toContain("verified");
});
