import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const profile = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev003-evidence-profile.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev003-evidence-assessment.md", import.meta.url),
  "utf8",
);

test("REV-003 profile is inventory-only and never claims proof", () => {
  expect(profile.personaSourceRevision).toBe("f0753e8b152ba6ea91cf12246134c0b7df171574");
  expect(profile.status).toBe(
    "linux_x64_browser_media_schema_v2_runtime_manager_productive_stability_pass_not_homologated",
  );
  expect(profile.scope).toContain("no separate workflow-run temporal stability");
  expect(profile.requiredFixture.status).toBe(
    "executed_in_real_runtimemanager_productive_linux_x64_three_sequential_jobs_not_homologated",
  );
  expect(profile.requiredFixture.defectiveVariantRequiredEveryRun).toBe(true);
  expect(profile.requiredFixture.executionPolicy).toContain(
    "never observed the defective variant fail",
  );
  expect(JSON.stringify(profile)).not.toContain('"status": "verified"');
});

test("REV-003 profile records reproducibility and media gaps explicitly", () => {
  expect(profile.workImage.baseDigestPinned).toBe(false);
  expect(profile.workImage.installedRuntimePins["agent-browser"]).toBe("0.39.4");
  expect(profile.evidenceCapabilities.video.status).toBe("gap");
  expect(profile.evidenceCapabilities.exportBeforeRemoval.status).toBe(
    "partial-infrastructure-unproven",
  );
  expect(profile.evidenceCapabilities.hiddenViewIndependence.status).toBe("unproven");
  expect(profile.evidenceCapabilities.playwrightTrace.status).toBe("product-test-only");
});

test("REV-003 browser sandbox and Kiri network constraints remain explicit", () => {
  expect(profile.workImage.browser.agentBrowserArgs).toBe("--no-sandbox,--disable-dev-shm-usage");
  expect(profile.containerIsolationObservedInPersona.kiriRestriction).toContain(
    "restricted policy is rejected on Kiri",
  );
  expect(assessment).toContain("Nenhum AC de REV-003 está integralmente homologado");
  expect(assessment).toContain("não usa desktop capture");
  expect(assessment).toContain("validate-rev003-evidence.mjs");
  expect(assessment).toContain("executa browser nem constitui prova real");
  expect(assessment).toContain("rev003-runner.mjs");
  expect(assessment).toContain("runtime-pass` REV-002 real foi observado");
  expect(assessment).toContain("probe-rev003-kiri-evidence.mjs");
  expect(assessment).toContain("três jobs sequenciais passaram");
  expect(assessment).toContain("sem ser evidência de homologação");
  expect(assessment).toContain("não instala ffmpeg");
  expect(assessment).not.toContain("REV-003 está homologada");
});

test("REV-003 stability evidence is explicit about its narrow scope", () => {
  const stability = profile.praxisEvidenceImage.stabilityEvidence;
  expect(stability.workflowRun).toBe("https://github.com/Personed/Praxis/actions/runs/47594967269");
  expect(stability.executions).toHaveLength(3);
  expect(new Set(stability.executions.map((item) => item.outcome))).toEqual(
    new Set(["rev003-browser-media-pass"]),
  );
  expect(stability.scope).toContain("one workflow run/revision");
  expect(stability.remainingGaps).toContain("RuntimeManager productive convergence");
  expect(stability.remainingGaps).toContain("REV-003 homologation");
});

test("RuntimeManager productive evidence keeps one-run scope", () => {
  const productive = profile.praxisEvidenceImage.runtimeManagerProductiveEvidence;
  expect(productive.workflowRun).toBe(
    "https://github.com/Personed/Praxis/actions/runs/47601991362",
  );
  expect(productive.imageDigest).toBe(profile.praxisEvidenceImage.ociImageDigest);
  expect(productive.artifactZipSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(productive.outcome).toContain("not_homologated");
  expect(productive.scope).toContain("one real productive RuntimeManager execution");
  expect(productive.scope).toContain("not product-wide READY");
  expect(productive.remainingGaps).toContain("hidden-view independence");
  expect(productive.remainingGaps).toContain("multiplatform support");
  expect(productive.remainingGaps).toContain("REV-003 homologation");
  expect(productive.failClosedIterations).toHaveLength(2);
  expect(assessment).toContain("Convergência produtiva RuntimeManager observada uma vez");
  expect(assessment).toContain("não homologa REV-003");
});

test("RuntimeManager productive stability evidence keeps narrow scope", () => {
  const stability = profile.praxisEvidenceImage.runtimeManagerProductiveStabilityEvidence;
  expect(stability.workflowRun).toBe("https://github.com/Personed/Praxis/actions/runs/47606964060");
  expect(stability.imageDigest).toBe(profile.praxisEvidenceImage.ociImageDigest);
  expect(stability.executions).toHaveLength(3);
  expect(new Set(stability.executions.map((item) => item.outcome))).toEqual(
    new Set(["runtime_manager_operation_ready_after_observed_browser_media_proof"]),
  );
  for (const execution of stability.executions) {
    expect(execution.artifactZipSha256).toMatch(/^[a-f0-9]{64}$/);
  }
  const evidence = JSON.parse(
    readFileSync(
      new URL(`../../../${stability.independentPostVerification}`, import.meta.url),
      "utf8",
    ),
  );
  expect(evidence.overall.artifactFilesChecked).toBe(24);
  expect(evidence.overall.artifactHashMismatches).toBe(0);
  expect(evidence.overall.artifactSizeMismatches).toBe(0);
  expect(evidence.overall.assertionsChecked).toBe(18);
  expect(evidence.overall.baselinePasses).toBe(3);
  expect(evidence.overall.defectiveDetections).toBe(3);
  expect(evidence.overall.minimumFinalFrameSsim).toBeGreaterThan(0.999);
  expect(evidence.executions).toHaveLength(3);
  expect(stability.outcome).toContain("not_homologated");
  expect(stability.scope).toContain("one workflow run/revision");
  expect(stability.scope).toContain("not product-wide READY");
  expect(stability.remainingGaps).toContain("hidden-view independence");
  expect(stability.remainingGaps).toContain("multiplatform support");
  expect(stability.remainingGaps).toContain("separate workflow-run temporal stability");
  expect(stability.remainingGaps).toContain("REV-003 homologation");
  expect(assessment).toContain("Estabilidade produtiva estreita RuntimeManager observada");
  expect(assessment).toContain("24/24 artefatos conferiram hash/tamanho");
  expect(assessment).toContain("não homologa REV-003");
});
