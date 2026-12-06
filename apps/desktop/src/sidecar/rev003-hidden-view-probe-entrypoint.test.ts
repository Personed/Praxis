import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  rev003HiddenViewProbeActivated,
  runRev003HiddenViewProbeEntrypoint,
} from "./rev003-hidden-view-probe-entrypoint";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

const roots: string[] = [];
function root() {
  const path = mkdtempSync(join(tmpdir(), "rev003-probe-entrypoint-"));
  roots.push(path);
  return path;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe("rev003 hidden-view probe entrypoint", () => {
  it("is inert unless probe-only activation is exactly enabled", async () => {
    expect(rev003HiddenViewProbeActivated({})).toBe(false);
    expect(rev003HiddenViewProbeActivated({ MODUS_REV003_HIDDEN_VIEW_PROBE: "true" })).toBe(false);
    expect(rev003HiddenViewProbeActivated({ MODUS_REV003_HIDDEN_VIEW_PROBE: "1" })).toBe(true);
    await runRev003HiddenViewProbeEntrypoint({});
  });

  it("writes an atomic terminal infrastructure_inconclusive result without fabricating provenance", async () => {
    const dir = root();
    const result = join(dir, "result.json");
    const artifacts = join(dir, "artifacts");
    await runRev003HiddenViewProbeEntrypoint({
      MODUS_REV003_HIDDEN_VIEW_PROBE: "1",
      MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT: result,
      MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT: artifacts,
    });
    const document = JSON.parse(readFileSync(result, "utf8"));
    expect(document).toMatchObject({
      kind: "rev003-hidden-view-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      externallyAdmittedProvenanceRequired: true,
      syntheticOriginOrModelSelection: false,
      productiveProbeEntrypointBoundary: true,
    });
    expect(document.inconclusiveOrFailureReason).toContain(
      "externally admitted ReviewRun provenance",
    );
    expect(document.claims.rev003Homologated).toBe(false);
    expect(document.artifactsMeasuredAtExecution).toBe(true);
    expect(document.infrastructureInconclusiveNeverCountsAsProof).toBe(true);
    expect(document.supportingArtifacts.runtimeDiagnosticsExport).toContain(artifacts);
    expect(document.supportingArtifacts.driverWindowDisplayDiagnostics).toContain(artifacts);
    expect(document.supportingArtifacts.negativeControlArtifacts).toContain(artifacts);
    expect(document.supportingArtifacts.runtimeDiagnosticsExport).toBeTruthy();
  });

  it("serves the packaged fixture factually on loopback and records its URL in diagnostics", async () => {
    const dir = root();
    const result = join(dir, "result.json");
    const artifacts = join(dir, "artifacts");
    await runRev003HiddenViewProbeEntrypoint({
      MODUS_REV003_HIDDEN_VIEW_PROBE: "1",
      MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT: result,
      MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT: artifacts,
      MODUS_RESOURCES_PATH: desktopRoot,
    });
    const document = JSON.parse(readFileSync(result, "utf8"));
    const diagnostics = JSON.parse(
      readFileSync(document.supportingArtifacts.runtimeDiagnosticsExport, "utf8"),
    );
    expect(diagnostics.fixtureUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
  });

  it("still emits a terminal result and closes fixture serving when artifact export fails", async () => {
    const dir = root();
    const result = join(dir, "result.json");
    const artifactFile = join(dir, "artifact-file");
    await import("node:fs").then(({ writeFileSync }) => writeFileSync(artifactFile, "x"));
    await runRev003HiddenViewProbeEntrypoint({
      MODUS_REV003_HIDDEN_VIEW_PROBE: "1",
      MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT: result,
      MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT: artifactFile,
      MODUS_RESOURCES_PATH: desktopRoot,
    });
    const document = JSON.parse(readFileSync(result, "utf8"));
    expect(document.proofOutcome).toBe("infrastructure_inconclusive");
    expect(document.inconclusiveOrFailureReason).toContain("unclassified probe entrypoint failure");
  });

  it("copies external factual provenance but still refuses partial execution composition", async () => {
    const dir = root();
    const result = join(dir, "result.json");
    const artifacts = join(dir, "artifacts");
    const provenance = join(dir, "provenance.json");
    await import("node:fs").then(({ writeFileSync }) => writeFileSync(provenance, "{}\n"));
    await runRev003HiddenViewProbeEntrypoint({
      MODUS_REV003_HIDDEN_VIEW_PROBE: "1",
      MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT: result,
      MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT: artifacts,
      MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE: provenance,
    });
    const document = JSON.parse(readFileSync(result, "utf8"));
    expect(document.proofOutcome).toBe("infrastructure_inconclusive");
    expect(document.supportingArtifacts.reviewProvenanceExport).toContain(artifacts);
    expect(document.inconclusiveOrFailureReason).toContain("execution composer is not available");
  });
});
