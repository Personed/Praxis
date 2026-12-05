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
  expect(dockerfile).toContain("DEBIAN_SNAPSHOT=20261201T000000Z");
  expect(dockerfile).toContain(`snapshot.debian.org/archive/debian/\${DEBIAN_SNAPSHOT}`);
  expect(dockerfile).toContain("npm ci --omit=dev --ignore-scripts");
  expect(lockfile.packages["node_modules/agent-browser"].version).toBe("0.39.4");
  expect(lockfile.packages["node_modules/agent-browser"].integrity).toMatch(/^sha512-/);
});

test("REV-003 evidence image contains runner/browser/media but claims no execution", () => {
  for (const required of [
    "chromium",
    "ffmpeg",
    "xvfb",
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
  expect(dockerfile).not.toMatch(/sudo|cap-add|privileged/);
  expect(profile.praxisEvidenceImage.status).toBe("profile_defined_not_built_not_executed");
  expect(profile.praxisEvidenceImage.proofStatus).toBe("not_executed");
  expect(profile.praxisEvidenceImage.ociImageDigest).toContain("unmeasured");
  expect(JSON.stringify(profile.praxisEvidenceImage)).not.toContain("verified");
});
