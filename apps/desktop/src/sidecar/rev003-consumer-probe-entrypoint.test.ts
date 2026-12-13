import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runRev003ConsumerProbeEntrypoint } from "./rev003-consumer-probe-entrypoint";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() as string, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rev003-entrypoint-"));
  tempDirs.push(dir);
  return dir;
}

describe("consumer probe entrypoint honest text", () => {
  it("marks the workflow implemented while keeping individual results non-probatory", async () => {
    const dir = tempDir();
    const resultPath = join(dir, "result.json");
    await runRev003ConsumerProbeEntrypoint({
      MODUS_REV003_CONSUMER_PROBE: "1",
      MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath,
      // no artifact root + no transport → infrastructure_inconclusive fast path
    });
    const result = JSON.parse(readFileSync(resultPath, "utf8"));
    expect(result.workflowImplemented).toBe(true);
    expect(result.proofOutcome).toBe("infrastructure_inconclusive");
    // individual execution NEVER claims proof regardless of inputs
    expect(result.proofOutcome).not.toBe("proof_pass");
    expect(result.nonProbatory).toContain("orchestrator");
    expect(result.claims.consumerConvergenceHomologated).toBe(false);
    expect(result.claims.rev003Homologated).toBe(false);
  });

  it("accepts absolute probe paths without transformation (run 49157399949 contract)", async () => {
    // Backend-required factual evidence: the productive entrypoint consumes
    // ABSOLUTE paths as-is. resolve() is idempotent over absolute paths —
    // the result file must be written exactly at the propagated absolute
    // result path, and rawArtifactRoot must be byte-identical to the
    // propagated absolute artifact root. This documents acceptance of the
    // harness contract without altering resolve().
    const dir = tempDir();
    const nested = join(dir, "deeply", "nested", "probe-output");
    const resultPath = join(nested, "result.json");
    const artifactRoot = join(nested, "artifacts");
    // sanity: the fixture inputs are factually absolute
    expect(resultPath.startsWith("/")).toBe(true);
    expect(artifactRoot.startsWith("/")).toBe(true);
    await runRev003ConsumerProbeEntrypoint({
      MODUS_REV003_CONSUMER_PROBE: "1",
      MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath,
      MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT: artifactRoot,
      // no transport → honest fast path, no workload executed
    });
    // written EXACTLY at the propagated absolute path — no cwd transformation
    const result = JSON.parse(readFileSync(resultPath, "utf8"));
    // byte-identical artifact root propagation — no transformation whatsoever
    expect(result.rawArtifactRoot).toBe(artifactRoot);
    expect(result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("never emits proof_pass for any individual execution outcome", async () => {
    const dir = tempDir();
    const resultPath = join(dir, "result.json");
    await runRev003ConsumerProbeEntrypoint({
      MODUS_REV003_CONSUMER_PROBE: "1",
      MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath,
      MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT: join(dir, "artifacts"),
      MODUS_REV003_CONSUMER_PROBE_CONTROL: "invented_control",
    });
    const result = JSON.parse(readFileSync(resultPath, "utf8"));
    expect(result.proofOutcome).not.toBe("proof_pass");
    expect(["composition_error", "infrastructure_inconclusive"]).toContain(result.proofOutcome);
  });
});
