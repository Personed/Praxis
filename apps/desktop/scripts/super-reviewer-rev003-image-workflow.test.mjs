import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/rev003-evidence-image.yml", import.meta.url),
  "utf8",
);

test("REV-003 image workflow builds offline-smoke artifacts without proof or publication", () => {
  for (const required of [
    "pull_request:",
    "push:",
    "apps/desktop/rev003-image/**",
    "docker build --pull --platform linux/amd64",
    "rev003-image-build/status.txt",
    'grep -F "156.0.8078.114"',
    'grep -F "0.39.4"',
    "--network none",
    "--read-only",
    "--cap-drop ALL",
    "--security-opt no-new-privileges:true",
    "--user 1000:1000",
    "build_smoke_only_not_rev003_proof",
    'ociRegistryDigest: "unpublished_unmeasured"',
    'proofStatus: "not_executed"',
  ]) {
    expect(workflow).toContain(required);
  }
  expect(workflow).not.toContain("packages: write");
  expect(workflow).not.toContain("docker push");
  expect(workflow).not.toContain("REV-003 está homologada");
});
