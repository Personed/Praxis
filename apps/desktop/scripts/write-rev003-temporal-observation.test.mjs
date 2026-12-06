import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  classifyTemporalObservation,
  writeTemporalObservation,
} from "./write-rev003-temporal-observation.mjs";

test("only successful harness plus valid independent validation is proof_pass", () => {
  expect(classifyTemporalObservation({ harnessExitCode: 0, validatorExitCode: 0 })).toBe(
    "proof_pass",
  );
  expect(classifyTemporalObservation({ harnessExitCode: 0, validatorExitCode: 1 })).toBe(
    "proof_failed",
  );
});

test("browser media proof attempt failure is product proof failure", () => {
  expect(
    classifyTemporalObservation({
      harnessExitCode: 1,
      validatorExitCode: 1,
      report: { events: [{ mutationKind: "run_rev003_browser_media_proof" }] },
    }),
  ).toBe("proof_failed");
});

test("writer measures manifest hash and preserves fail-closed classification", () => {
  const root = mkdtempSync(join(tmpdir(), "temporal-observation-"));
  try {
    mkdirSync(join(root, "evidence/nested"), { recursive: true });
    writeFileSync(
      join(root, "evidence/nested/manifest.json"),
      JSON.stringify({ imageDigest: "sha256:" + "c".repeat(64), kiriVersion: "9.9.9" }),
    );
    writeFileSync(
      join(root, "report.json"),
      JSON.stringify({ operation: { artifact_version: "0.3.0" } }),
    );
    const observation = writeTemporalObservation({
      outputPath: join(root, "temporal-observation.json"),
      reportPath: join(root, "report.json"),
      evidenceDir: join(root, "evidence"),
      workflowRunId: 42,
      workflowRunAttempt: 1,
      startedAtUtc: "2026-12-06T06:00:00Z",
      commitSha: "4aaf504437c4415073dd76f6a500ee3835a3f0f5",
      proofSchema: "rev003-runtime-manager-productive-v1",
      imageDigest: "sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
      kiriVersion: "0.3.0",
      harnessExitCode: 0,
      validatorExitCode: 0,
    });
    expect(observation.classification).toBe("proof_pass");
    expect(observation.artifactManifestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(observation.imageDigest).toBe(`sha256:${"c".repeat(64)}`);
    expect(observation.kiriVersion).toBe("9.9.9");
    expect(observation.workflowConclusionOnly).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
