import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import {
  computeTemporalScoreboard,
  rev003TemporalMinimumSeparationMs,
  revalidateDownloadedTemporalArtifacts,
  temporalPassSeparationSatisfied,
} from "./scoreboard-rev003-temporal-assurance.mjs";

function observation(runId, classification = "proof_pass", day = runId) {
  return {
    workflowRunId: runId,
    workflowRunAttempt: 1,
    startedAtUtc: `2026-12-${String(day).padStart(2, "0")}T06:00:00Z`,
    finishedAtUtc: `2026-12-${String(day).padStart(2, "0")}T06:12:00Z`,
    commitSha: "4aaf504437c4415073dd76f6a500ee3835a3f0f5",
    proofSchema: "rev003-runtime-manager-productive-v1",
    imageDigest: "sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
    kiriVersion: "0.3.0",
    classification,
    validatorResult: classification === "proof_pass" ? "valid" : "failed",
    artifactManifestSha256: "a".repeat(64),
    artifactBytesRevalidated: true,
    platformScope: rev003LinuxX64OwnerScope,
  };
}

test("downloaded artifact revalidation requires exactly one hash-matching contained manifest", () => {
  const root = mkdtempSync(join(tmpdir(), "temporal-revalidation-"));
  try {
    mkdirSync(join(root, "evidence"), { recursive: true });
    const manifest = join(root, "evidence/manifest.json");
    writeFileSync(manifest, "{}\n");
    const sha256 = createHash("sha256").update(Buffer.from("{}\n")).digest("hex");
    const calls = [];
    expect(
      revalidateDownloadedTemporalArtifacts(root, sha256, (manifestPath, artifactRoot) => {
        calls.push({ manifestPath, artifactRoot });
      }),
    ).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].artifactRoot).toBe(join(root, "evidence"));
    expect(revalidateDownloadedTemporalArtifacts(root, "0".repeat(64), () => {})).toBe(false);
    writeFileSync(join(root, "second-manifest.json"), "");
    expect(revalidateDownloadedTemporalArtifacts(root, sha256, () => {})).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("five validated passes in distinct workflow runs become a non-homologated candidate", () => {
  const result = computeTemporalScoreboard([1, 2, 3, 4, 5].map((run) => observation(run)));
  expect(result.state).toBe("candidate_temporal_stability");
  expect(result.consecutiveProofPasses).toBe(5);
  expect(result.distinctWorkflowRunIds).toEqual([1, 2, 3, 4, 5]);
  expect(result.platformScope.decision).toBe(
    "scoped to Linux x64 by owner decision; multiplatform documented out of scope",
  );
  expect(result.multiplatformSupport).toBe(false);
  expect(result.rev003Homologated).toBe(false);
  expect(result.productWideReady).toBe(false);
  expect(result.reviewerHomologated).toBe(false);
});

test("infrastructure inconclusive breaks consecutive pass counting without becoming evidence", () => {
  const result = computeTemporalScoreboard([
    ...[1, 2, 3, 4].map((run) => observation(run)),
    observation(5, "infrastructure_inconclusive"),
  ]);
  expect(result.state).toBe("inconclusive");
  expect(result.consecutiveProofPasses).toBe(0);
});

test("latest proof failure regresses the scoreboard", () => {
  const result = computeTemporalScoreboard([
    ...[1, 2, 3, 4, 5].map((run) => observation(run)),
    observation(6, "proof_failed"),
  ]);
  expect(result.state).toBe("regressed");
  expect(result.consecutiveProofPasses).toBe(0);
});

test("duplicate workflow runs are rejected as temporal evidence", () => {
  const result = computeTemporalScoreboard([observation(1), observation(1)]);
  expect(result.state).toBe("inconclusive");
  expect(result.errors.join("\n")).toContain("duplicate workflowRunId");
});

test("passes clustered on the same calendar day are not temporal stability", () => {
  const observations = [1, 2, 3, 4, 5].map((run) => observation(run));
  for (const item of observations) {
    item.startedAtUtc = "2026-12-06T06:00:00Z";
    item.finishedAtUtc = "2026-12-06T06:12:00Z";
  }
  const result = computeTemporalScoreboard(observations);
  expect(result.state).toBe("observing");
  expect(result.separatedInTime).toBe(false);
});

test("temporal separation requires a real minimum interval of at least twenty hours", () => {
  expect(rev003TemporalMinimumSeparationMs).toBe(20 * 60 * 60 * 1000);
  const observations = [1, 2].map((run) => observation(run));
  observations[0].finishedAtUtc = "2026-12-01T23:59:00Z";
  observations[1].finishedAtUtc = "2026-12-02T00:01:00Z";
  expect(temporalPassSeparationSatisfied(observations)).toBe(false);
  observations[1].finishedAtUtc = "2026-12-02T19:58:59Z";
  expect(temporalPassSeparationSatisfied(observations)).toBe(false);
  observations[1].finishedAtUtc = "2026-12-02T19:59:00Z";
  expect(temporalPassSeparationSatisfied(observations)).toBe(true);
});

test("passes clustered across the UTC midnight boundary are not temporal stability", () => {
  const observations = [1, 2, 3, 4, 5].map((run) => observation(run));
  for (const [index, item] of observations.entries()) {
    const finished = new Date(Date.parse("2026-12-01T23:59:00Z") + index * 60_000);
    const started = new Date(finished.getTime() - 30_000);
    item.startedAtUtc = started.toISOString().replace(/\.\d{3}Z$/, "Z");
    item.finishedAtUtc = finished.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const result = computeTemporalScoreboard(observations);
  expect(result.state).toBe("observing");
  expect(result.separatedInTime).toBe(false);
});

test("proof passes without artifact-byte revalidation cannot become temporal evidence", () => {
  const observations = [1, 2, 3, 4, 5].map((run) => observation(run));
  observations[3].artifactBytesRevalidated = false;
  const result = computeTemporalScoreboard(observations);
  expect(result.state).toBe("inconclusive");
  expect(result.artifactRevalidationValid).toBe(false);
  expect(result.errors.join("\n")).toContain("artifact bytes were not revalidated");
});

test("mixed schema or image identity prevents candidate inflation", () => {
  const observations = [1, 2, 3, 4, 5].map((run) => observation(run));
  observations[4].imageDigest = `sha256:${"b".repeat(64)}`;
  const result = computeTemporalScoreboard(observations);
  expect(result.state).toBe("observing");
  expect(result.sameImageDigest).toBe(false);
});
