import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/rev003-evidence-image.yml", import.meta.url),
  "utf8",
);

test("REV-003 image workflow separates PR smoke from main-only pinned publication", () => {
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
    "if: github.event_name == 'push' && github.ref == 'refs/heads/main'",
    "needs: linux-amd64-build-smoke",
    "packages: write",
    'docker push "$tagged"',
    "grep -oE 'digest: sha256:[0-9a-f]{64}'",
    "ghcr.io/personed/praxis-rev003-evidence:rev003-${{ github.sha }}-${{ github.run_id }}",
    "ghcr.io/personed/praxis-rev003-evidence@${digest}",
    "published_build_smoke_only_not_rev003_proof",
    "unique commit/run tag only; no latest or mutable release tag",
  ]) {
    expect(workflow).toContain(required);
  }
  expect(workflow.match(/packages: write/g)).toHaveLength(1);
  expect(workflow.match(/docker push/g)).toHaveLength(1);
  expect(workflow).not.toContain("workflow_dispatch:");
  expect(workflow).not.toContain(":latest");
  expect(workflow).not.toContain("REV-003 está homologada");
});
