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
