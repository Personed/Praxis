import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const composer = vi.hoisted(() => ({ compose: vi.fn() }));
vi.mock("../main/browser/rev003-hidden-view-execution-composer", () => ({
  composeRev003HiddenViewExecution: composer.compose,
  hiddenViewComposerProofOutcome: (error: unknown) =>
    (error as { proofOutcome?: string })?.proofOutcome === "proof_failed"
      ? "proof_failed"
      : "infrastructure_inconclusive",
}));

import {
  rev003HiddenViewProbeActivated,
  runRev003HiddenViewProbeEntrypoint,
} from "./rev003-hidden-view-probe-entrypoint";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
];

const roots: string[] = [];
function root() {
  const path = mkdtempSync(join(tmpdir(), "rev003-probe-entrypoint-"));
  roots.push(path);
  return path;
}

function manifest(captureRoot: string) {
  return {
    schemaVersion: 1,
    kind: "rev003-hidden-view-probe-provenance",
    probeOriginLabel: "rev003-hidden-view-probe-no-user-workload",
    primaryConversationId: "conversation-1",
    alternateConversationId: "conversation-2",
    captureRoot,
    initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    runtime: {
      installationId: "installation",
      compatibleProfileKey: "profile",
      platform: "linux-x64",
      ownership: "managed",
    },
    negativeControls: [{ captureSessionId: "negative-capture" }],
    scenarios: states.map((hiddenState, index) => ({
      hiddenState,
      scope: {
        runId: `review-run-${index}`,
        originSessionId: "origin-session",
        originAgentRunId: "origin-run",
        sourceSnapshotId: `source-snapshot-${index}`,
        sessionScope: `child-session-${index}`,
      },
      attemptId: `attempt-${index}`,
      provenance: {
        originMessageId: "origin-message",
        workspaceId: "workspace",
        mode: "review",
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
    })),
  };
}

function provenanceFile(dir: string, captureRoot: string) {
  mkdirSync(captureRoot, { recursive: true });
  const path = join(dir, "provenance.json");
  writeFileSync(path, JSON.stringify(manifest(captureRoot)));
  return path;
}

import { mkdirSync } from "node:fs";

function envFor(dir: string, provenance?: string) {
  return {
    MODUS_REV003_HIDDEN_VIEW_PROBE: "1",
    MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT: join(dir, "result.json"),
    MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT: join(dir, "artifacts"),
    MODUS_RESOURCES_PATH: desktopRoot,
    ...(provenance ? { MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE: provenance } : {}),
  };
}

beforeEach(() => composer.compose.mockReset());
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe("rev003 hidden-view probe entrypoint", () => {
  it("is inert unless probe-only activation is exactly enabled", async () => {
    expect(rev003HiddenViewProbeActivated({})).toBe(false);
    expect(rev003HiddenViewProbeActivated({ MODUS_REV003_HIDDEN_VIEW_PROBE: "true" })).toBe(false);
    expect(rev003HiddenViewProbeActivated({ MODUS_REV003_HIDDEN_VIEW_PROBE: "1" })).toBe(true);
    await runRev003HiddenViewProbeEntrypoint({});
    expect(composer.compose).not.toHaveBeenCalled();
  });

  it("writes terminal infrastructure_inconclusive without fabricating missing provenance or window", async () => {
    const dir = root();
    const result = join(dir, "result.json");
    await runRev003HiddenViewProbeEntrypoint(envFor(dir));
    const document = JSON.parse(readFileSync(result, "utf8"));
    expect(document).toMatchObject({
      kind: "rev003-hidden-view-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      externallyAdmittedProvenanceRequired: true,
      syntheticOriginOrModelSelection: false,
      productiveProbeEntrypointBoundary: true,
    });
    expect(document.inconclusiveOrFailureReason).toContain("required factual execution inputs");
    expect(document.inconclusiveOrFailureReason).toContain(
      "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE",
    );
    expect(document.supportingArtifacts).toEqual({});
    expect(composer.compose).not.toHaveBeenCalled();
  });

  it("records a provisioning error as the terminal result before executing any scenarios", async () => {
    const dir = root();
    const env = envFor(dir);
    await runRev003HiddenViewProbeEntrypoint(env, {
      provision: async () => {
        throw new Error("probe conversation was not confirmed");
      },
    });
    const document = JSON.parse(readFileSync(env.MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT, "utf8"));
    expect(document).toMatchObject({
      proofOutcome: "infrastructure_inconclusive",
      inconclusiveOrFailureReason:
        "probe provisioning failed: probe conversation was not confirmed",
      supportingArtifacts: {},
    });
    expect(composer.compose).not.toHaveBeenCalled();
  });

  it("composes only after serving the fixture on loopback with provenance and virtual window present", async () => {
    const dir = root();
    const artifacts = join(dir, "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const provenance = provenanceFile(dir, join(artifacts, "captures"));
    composer.compose.mockImplementation(async () => {
      return {
        evidenceDocumentPath: join(artifacts, "evidence.json"),
        evidenceDocument: {},
        scenarioFacts: [
          {
            hiddenState: "tab_deselected",
            runId: "review-run-0",
            attemptId: "attempt-0",
            captureSessionId: "capture-0",
          },
          {
            hiddenState: "panel_suppressed_by_overlay",
            runId: "review-run-1",
            attemptId: "attempt-1",
            captureSessionId: "capture-1",
          },
        ],
        captureSessionArtifactPath: "supporting/negative-controls.json",
        supportingArtifacts: {
          runtimeDiagnosticsExport: "supporting/runtime-diagnostics/index.json",
          reviewProvenanceExport: "supporting/review-provenance.json",
          driverWindowDisplayDiagnostics: "supporting/driver-window-display-diagnostics.json",
          negativeControlArtifacts: ["supporting/negative-controls.json"],
        },
      };
    });
    const result = join(dir, "result.json");
    await runRev003HiddenViewProbeEntrypoint(
      { ...envFor(dir, provenance), GITHUB_RUN_ID: "123456", GITHUB_RUN_ATTEMPT: "7" },
      { virtualWindow: {} },
    );
    expect(composer.compose).toHaveBeenCalledOnce();
    expect(composer.compose.mock.calls[0]?.[0].fixtureUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/,
    );
    expect(composer.compose.mock.calls[0]?.[0].externalCorrelation).toMatchObject({
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
    });
    const document = JSON.parse(readFileSync(result, "utf8"));
    expect(document).toMatchObject({ proofOutcome: "proof_pass" });
    expect(document.scenarioFacts).toHaveLength(2);
    expect(document.scenarioFacts[0]).toMatchObject({
      hiddenState: "tab_deselected",
      runId: "review-run-0",
      attemptId: "attempt-0",
      captureSessionId: "capture-0",
    });
    expect(document.runId).toBeUndefined();
    expect(document.attemptId).toBeUndefined();
    expect(document.reviewRunIds).toBeUndefined();
    expect(document.captureSessionIds).toBeUndefined();
    expect(document.externalCorrelation.observationRunId).toBe("ci-123456");
    expect(document.externalCorrelation.observationAttemptId).toBe("ci-7");
    expect(document.externalCorrelation.nonProductiveCorrelationOnly).toBe(true);
    expect(document.externalCorrelation.provenanceSourceOfTruth).toBe(
      "per_scenario_productive_execution_facts",
    );
    expect(document.inconclusiveOrFailureReason).toBeUndefined();
    expect(document.supportingArtifacts.negativeControlArtifacts).toEqual([
      "supporting/negative-controls.json",
    ]);
  });

  it("preserves driver proof_failed and maps unclassified composer failure to inconclusive", async () => {
    for (const [error, outcome] of [
      [Object.assign(new Error("continuity"), { proofOutcome: "proof_failed" }), "proof_failed"],
      [new Error("missing factual scope"), "infrastructure_inconclusive"],
    ] as const) {
      const dir = root();
      const artifacts = join(dir, "artifacts");
      mkdirSync(artifacts, { recursive: true });
      const provenance = provenanceFile(dir, join(artifacts, "captures"));
      composer.compose.mockRejectedValueOnce(error);
      await runRev003HiddenViewProbeEntrypoint(envFor(dir, provenance), { virtualWindow: {} });
      const document = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
      expect(document.proofOutcome).toBe(outcome);
      expect(document.evidenceDocumentPath).toBeUndefined();
    }
  });

  it("rejects unsupported provenance instead of treating file presence as authorization", async () => {
    const dir = root();
    const provenance = join(dir, "provenance.json");
    writeFileSync(provenance, "{}\n");
    await runRev003HiddenViewProbeEntrypoint(envFor(dir, provenance), { virtualWindow: {} });
    const document = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
    expect(document.proofOutcome).toBe("infrastructure_inconclusive");
    expect(document.inconclusiveOrFailureReason).toContain("unsupported provenance manifest");
    expect(composer.compose).not.toHaveBeenCalled();
  });
});
