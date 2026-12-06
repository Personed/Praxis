import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const matrix = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/kiri-compatibility-matrix.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/kiri-bootstrap-assessment.md", import.meta.url),
  "utf8",
);

test("REV-002 matrix pins every known artifact hash and never pre-selects launch platforms", () => {
  expect(matrix.personaSourceRevision).toBe("f0753e8b152ba6ea91cf12246134c0b7df171574");
  expect(matrix.kiriVersion).toBe("0.3.0");
  expect(matrix.releaseSelection.selectedCombinations).toEqual([]);
  expect(matrix.artifacts.length).toBeGreaterThanOrEqual(8);
  for (const artifact of matrix.artifacts) {
    expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.url).toContain("https://github.com/libracoder/kiri/releases/download/v0.3.0/");
    expect(["planned", "verified", "blocked", "not_selected", "not_executed"]).toContain(
      artifact.status,
    );
  }
});

test("REV-002 combinations distinguish partial Linux evidence without claiming support", () => {
  expect(matrix.combinations.length).toBeGreaterThanOrEqual(7);
  for (const combination of matrix.combinations) {
    expect(["planned", "partially_verified", "blocked", "not_executed"]).toContain(
      combination.status,
    );
    expect(combination.requiredProof).toBeTruthy();
  }
  const linux = matrix.combinations.find((item) => item.id === "linux-x64-systemd-deb");
  expect(linux.status).toBe("partially_verified");
  expect(linux.proofEvidence.unprovenRequiredCapabilities).toContain(
    "coexistence with a preexisting Docker engine/context on a non-ephemeral host",
  );
  for (const combination of matrix.combinations.filter((item) => item.id !== linux.id)) {
    expect(combination.status).not.toBe("verified");
  }
  expect(matrix.combinations.map((item) => item.id)).toContain("windows-x64-wsl-absent");
  expect(matrix.combinations.map((item) => item.id)).toContain("macos-arm64");
});

test("nested macOS probe is classified as host-blocked and proves container smoke is mandatory", () => {
  const run = matrix.verificationRuns.find(
    (item) => item.id === "2026-12-05-macos-arm64-nested-vm",
  );
  expect(run.status).toBe("blocked");
  expect(run.blockerClass).toBe("host-virtualization-unavailable-in-test-vm");
  expect(run.conclusion).toContain("Does not homologate or reject macOS support");
  expect(run.conclusion).toContain("real container-create smoke");
  const evidence = JSON.parse(
    readFileSync(new URL(`../../../docs/super-reviewer/${run.evidence}`, import.meta.url), "utf8"),
  );
  expect(evidence.capabilityResults.containerCreate).toBe("blocked");
  expect(evidence.observations.kiriInfoOSType).toBe("linux");
  expect(evidence.observations.containerCreate).toContain("does not support virtualization");
});

test("assessment remains consistent with the machine matrix and REV-003 boundary", () => {
  expect(assessment).toContain(
    "nenhuma homologação pode aceitar `doctor`, `info`, socket ou versão",
  );
  expect(assessment).toContain("`linux-x64-systemd-deb` está `partially_verified`");
  expect(assessment).toContain("--no-sandbox,--disable-dev-shm-usage");
  expect(assessment).toContain(
    "A prova pelo RuntimeManager produtivo executou uma vez com sucesso nessa combinação no run `47601991362` e depois repetiu o caminho produtivo em três jobs sequenciais",
  );
  expect(assessment).not.toContain("macOS está homologado");
  expect(assessment).not.toContain("Windows está homologado");
});

test("records the scoped native results against the measured package hashes", () => {
  const runs = matrix.verificationRuns.filter((run) => run.id.startsWith("gh-47595447237-"));
  expect(runs).toHaveLength(6);
  const report = JSON.parse(
    readFileSync(
      new URL(`../../../docs/super-reviewer/${runs[0].evidence}`, import.meta.url),
      "utf8",
    ),
  );
  for (const run of runs) {
    const platform = report.platforms.find((item) => `gh-47595447237-${item.job}` === run.id);
    const packagePin = matrix.artifacts.find((item) => item.package === run.artifact);
    const combination = matrix.combinations.find((item) => item.id === run.combination);
    expect(run.scope).toBe("container-runtime-only");
    expect(run.artifactSha256).toBe(platform.packageSha256Measured);
    expect(run.artifactSha256).toBe(packagePin.sha256);
    expect(run.status).toBe(platform.outcome === "runtime-pass" ? "verified" : "blocked");
    expect(combination.status).toBe(
      platform.outcome === "runtime-pass" ? "partially_verified" : "blocked",
    );
    if (platform.host.platform === "windows") {
      expect(platform.signature).toEqual({ status: "NotSigned", signer: null });
      expect(packagePin.signature).toContain("Authenticode NotSigned");
    }
  }
});

test("RuntimeManager productive verification keeps narrow scope", () => {
  const linux = matrix.combinations.find((item) => item.id === "linux-x64-systemd-deb");
  expect(linux.proofEvidence.runtimeManagerProductiveEvidence.workflowRun).toBe(
    "https://github.com/Personed/Praxis/actions/runs/47601991362",
  );
  expect(linux.proofEvidence.runtimeManagerProductiveEvidence.scope).toContain(
    "not product-wide READY",
  );
  expect(linux.proofEvidence.unprovenRequiredCapabilities).toContain(
    "full browser/REV-003 product readiness beyond narrow repeated RuntimeManager executions in one workflow run on ephemeral Linux x64 runners",
  );
  const run = matrix.verificationRuns.find(
    (item) => item.id === "gh-47601991362-runtime-manager-productive-proof",
  );
  expect(run.status).toBe("verified");
  expect(run.scope).toBe("runtime-manager-rev003-browser-media-single-run");
  expect(run.conclusion).toContain("not product-wide READY");
  expect(run.conclusion).toContain("REV-003 homologation");
});

test("RuntimeManager productive stability verification keeps narrow scope", () => {
  const linux = matrix.combinations.find((item) => item.id === "linux-x64-systemd-deb");
  const stability = linux.proofEvidence.runtimeManagerProductiveStabilityEvidence;
  expect(stability.workflowRun).toBe("https://github.com/Personed/Praxis/actions/runs/47606964060");
  expect(stability.outcome).toBe(
    "runtime_manager_productive_stability_three_sequential_jobs_pass_not_homologated",
  );
  expect(stability.scope).toContain("one workflow run/revision");
  expect(stability.scope).toContain("not product-wide READY");
  const run = matrix.verificationRuns.find(
    (item) => item.id === "2026-12-06-linux-x64-runtime-manager-productive-stability-gh47606964060",
  );
  expect(run.status).toBe("partially_verified");
  expect(run.scope).toBe("runtime-manager-rev003-browser-media-productive-stability-narrow");
  expect(run.conclusion).toContain("narrow productive repeatability");
  expect(run.conclusion).toContain("not product-wide READY");
  expect(run.conclusion).toContain("REV-003 homologation");
});
