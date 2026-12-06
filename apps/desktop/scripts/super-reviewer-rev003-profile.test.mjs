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
    "linux_x64_browser_media_schema_v1_passed_once_schema_v2_not_executed_not_homologated",
  );
  expect(profile.scope).toContain("no cross-platform, hidden-view, multi-run");
  expect(profile.requiredFixture.status).toBe("executed_once_linux_x64_schema_v1_not_homologated");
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
  expect(assessment).toContain("primeira execução Linux passou");
  expect(assessment).toContain("sem ser evidência de homologação");
  expect(assessment).toContain("não instala ffmpeg");
  expect(assessment).not.toContain("REV-003 está homologada");
});
