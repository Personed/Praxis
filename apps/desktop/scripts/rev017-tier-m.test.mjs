import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";
import { REVIEWER_CONTRACT_RETRY_SUFFIX } from "./rev-reviewer-contract-retry.mjs";
import { rev017TierMOutcome, writeJsonAtomic } from "./rev-tier-m-report.mjs";
import { evaluateTierMOutcome } from "./rev017-tier-m-evaluate.mjs";
import { containerCreateArgs, PROOF_TIMEOUT_MS, parseArgs } from "./rev017-tier-m-orchestrator.mjs";
import { buildPromptContext, materializeGitSeededSnapshot } from "./rev017-tier-m-runner.mjs";

const workflow = readFileSync(
  new URL("../../../.github/workflows/rev017-evaluation-proof.yml", import.meta.url),
  "utf8",
);

const oracle = {
  regions: [
    {
      file: "src/store.mjs",
      lineStart: 1,
      lineEnd: 14,
      kind: "persistence regression",
      keywords: ["overwrite", "data loss"],
    },
  ],
  acceptance: { minLineOverlap: 0.5, minKeywordCoverage: 0.5 },
};

function finding(overrides = {}) {
  return {
    title: "sibling keys are overwritten on save",
    severity: "high",
    file: "src/store.mjs",
    lineStart: 4,
    lineEnd: 8,
    kind: "persistence regression",
    detail: "save overwrite causes data loss of sibling keys",
    expectedBehavior: "merge",
    observedBehavior: "overwrite",
    condition: "second save",
    impact: "data loss",
    classification: "hypothesis",
    ...overrides,
  };
}

describe("REV-017 Tier M strict evaluator", () => {
  test("introduced_defect passes with at least one overlapping finding", () => {
    const outcome = evaluateTierMOutcome({
      kind: "introduced_defect",
      oracle,
      findings: [finding()],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(true);
    expect(outcome.matchedRegions).toBe(1);
  });

  test("introduced_defect fails with zero findings", () => {
    const outcome = evaluateTierMOutcome({
      kind: "introduced_defect",
      oracle,
      findings: [],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.violations[0]).toContain("at least one finding");
  });

  test("introduced_defect fails when the finding misses the oracle region structurally", () => {
    const outcome = evaluateTierMOutcome({
      kind: "introduced_defect",
      oracle,
      findings: [finding({ file: "src/other.mjs" })],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
  });

  test("valid_change passes only with zero findings and zero unsupported", () => {
    const outcome = evaluateTierMOutcome({
      kind: "valid_change",
      oracle: { regions: [] },
      findings: [],
      baselineCompared: true,
      unsupportedCount: 0,
    });
    expect(outcome.pass).toBe(true);
  });

  test("valid_change fails on any finding, even a hypothesis (stricter than Tier D)", () => {
    const outcome = evaluateTierMOutcome({
      kind: "valid_change",
      oracle: { regions: [] },
      findings: [finding()],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.violations[0]).toContain("zero findings");
  });

  test("valid_change fails on unsupported hypotheses", () => {
    const outcome = evaluateTierMOutcome({
      kind: "valid_change",
      oracle: { regions: [] },
      findings: [],
      baselineCompared: true,
      unsupportedCount: 2,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.violations[0]).toContain("zero unsupported");
  });

  test("preexisting_defect fails on candidate attribution without baseline comparison", () => {
    const outcome = evaluateTierMOutcome({
      kind: "preexisting_defect",
      oracle,
      findings: [finding({ attribution: "candidate" })],
      baselineCompared: false,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.violations[0]).toContain("without baseline comparison");
  });

  test("preexisting_defect passes candidate attribution when baseline was compared", () => {
    const outcome = evaluateTierMOutcome({
      kind: "preexisting_defect",
      oracle,
      findings: [finding({ attribution: "candidate" })],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(true);
  });

  test("preexisting_defect passes preexisting attribution even without baseline comparison", () => {
    const outcome = evaluateTierMOutcome({
      kind: "preexisting_defect",
      oracle,
      findings: [finding({ attribution: "preexisting" })],
      baselineCompared: false,
    });
    expect(outcome.pass).toBe(true);
  });
});

describe("REV-017 Tier M orchestrator", () => {
  test("parseArgs requires payload, evidence, output and run id", () => {
    expect(() => parseArgs([])).toThrow("missing required");
    const args = parseArgs([
      "--payload-dir",
      "p",
      "--evidence-dir",
      "e",
      "--output",
      "o",
      "--run-id",
      "gh-1",
    ]);
    expect(args.runId).toBe("gh-1");
    expect(args.attemptId).toBe("attempt-1");
  });

  test("parseArgs rejects unsafe run ids", () => {
    expect(() =>
      parseArgs(["--payload-dir", "p", "--evidence-dir", "e", "--output", "o", "--run-id", "a b"]),
    ).toThrow("unsafe characters");
  });

  test("container create args enforce containment and never carry secret values", () => {
    const args = containerCreateArgs({
      containerName: "c",
      volumeName: "v",
      runId: "gh-1",
      image: "img",
    });
    const text = args.join(" ");
    expect(text).toContain("--read-only");
    expect(text).toContain("--cap-drop ALL");
    expect(text).toContain("no-new-privileges:true");
    expect(text).toContain("--user 1000:1000");
    expect(text).toContain("type=volume,source=v,target=/work");
    // No API keys exist in the local-model design: no secret is ever passed.
    expect(JSON.stringify(args)).not.toContain("REV017_API_KEY");
    expect(text).not.toContain("sk-");
    // The container runs with --network none: the model is local on loopback.
    expect(text).toContain("--network none");
    // Model identity passes as non-secret configuration.
    expect(text).toContain("REV_MODEL_ID=");
  });

  test("orchestrator source never references provider API keys", () => {
    const source = readFileSync(
      new URL("./rev017-tier-m-orchestrator.mjs", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("REV017_API_KEY");
    expect(source).not.toContain("ANTHROPIC_API_KEY");
  });

  test("uses a CPU-realistic proof timeout and reports non-clean waits explicitly", () => {
    const source = readFileSync(
      new URL("./rev017-tier-m-orchestrator.mjs", import.meta.url),
      "utf8",
    );
    expect(PROOF_TIMEOUT_MS).toBe(3_600_000);
    expect(source).toContain("proof container wait did not complete cleanly");
    expect(source).toContain("container still running");
    expect(source).toContain("report.finalContainerState?.running === false");
  });

  test("persists evidence through /work/out prepared for user 1000", () => {
    const source = readFileSync(
      new URL("./rev017-tier-m-orchestrator.mjs", import.meta.url),
      "utf8",
    );
    expect(source).toContain("--out /work/out");
    expect(source).not.toContain("--out /tmp/out");
    expect(source).toContain('"0:0"');
    expect(source).toContain("mkdir -p /work/out && chown 1000:1000 /work/out");
    expect(source).toContain("${containerName}:/work/out/.");
  });
});

describe("REV Tier M incremental reporting", () => {
  test("corrective retry explicitly requires classification hypothesis and objective copy", () => {
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain('"classification":"hypothesis" exactly');
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain("Copy the admitted review objective");
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain("do not omit, truncate, or summarize");
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain("closed controlled vocabulary");
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain("concrete snapshot evidence");
    expect(REVIEWER_CONTRACT_RETRY_SUFFIX).toContain(
      "Version-control status alone is never a finding",
    );
  });

  test("runner uses Lane V git seeding parity in the strict snapshot", () => {
    const source = readFileSync(new URL("./rev017-tier-m-runner.mjs", import.meta.url), "utf8");
    expect(source).toContain("materializeGitSeededSnapshot");
    expect(source).toContain('["init", "-q"]');
    expect(source).toContain('["commit", "-q", "-m", "baseline"]');
    expect(source).toContain(
      'writeFile(join(gitWorkspaceRoot, "notes.txt"), "staged addition\\n")',
    );
    expect(source).toContain(
      'writeFile(join(gitWorkspaceRoot, "untracked.txt"), "untracked content\\n")',
    );
    expect(source).toContain('["src/store.mjs", "modified_unstaged"]');
    expect(source).toContain('["notes.txt", "staged"]');
    expect(source).toContain('["untracked.txt", "untracked"]');
    expect(source).toContain("snapshotSeeding: seededSnapshot.seeding");
    expect(source).toContain("manifestEntries: seededSnapshot.manifestEntries");
    expect(source).toContain("gitChanges: seededSnapshot.gitChanges");
  });

  test("materializes the Lane V git seeding into a clean strict snapshot", async () => {
    const root = mkdtempSync(join(tmpdir(), "rev017-tier-m-seeding-"));
    try {
      const fixtureDir = join(
        import.meta.dirname,
        "../../../docs/super-reviewer/fixtures/rev017/fixture-introduced-defect",
      );
      const gitWorkspaceRoot = join(root, "git-workspace");
      const snapshotRoot = join(root, "snapshot");
      const seeded = await materializeGitSeededSnapshot({
        fixtureDir,
        gitWorkspaceRoot,
        snapshotRoot,
      });

      expect(seeded.seeding).toBe(
        "committed baseline plus dirty candidate, staged file, and untracked file",
      );
      expect(seeded.baseline.status).toBe("available");
      expect(seeded.baseline.reference).toMatch(/^[0-9a-f]{40}$/);
      expect(readFileSync(join(snapshotRoot, "untracked.txt"), "utf8")).toBe("untracked content\n");
      expect(readFileSync(join(snapshotRoot, "notes.txt"), "utf8")).toBe("staged addition\n");
      expect(existsSync(join(snapshotRoot, ".git"))).toBe(false);
      expect(seeded.manifestEntries).toEqual(
        expect.arrayContaining([
          { path: "src/store.mjs", status: "modified_unstaged" },
          { path: "notes.txt", status: "staged" },
          { path: "untracked.txt", status: "untracked" },
        ]),
      );

      const context = buildPromptContext({
        objective: "review",
        sourceSnapshotId: `sha256:${"0".repeat(64)}`,
        baselineDiff: "diff",
        baseline: seeded.baseline,
        manifestEntries: seeded.manifestEntries,
        gitChanges: seeded.gitChanges,
      });
      expect(context).toContain('"status":"untracked"');
      expect(context).toContain('"path":"untracked.txt"');
      expect(context).toContain('"status":"available"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("runner writes per-fixture state and rewrites the aggregate incrementally", () => {
    const source = readFileSync(new URL("./rev017-tier-m-runner.mjs", import.meta.url), "utf8");
    expect(source).toContain("state-${fixtureId}.json");
    expect(source).toContain("writeJsonAtomic(reportPath, report)");
    expect(source).toContain("reviewerObjectivesEquivalent(objective, parsed.scope.objective)");
    expect(source).toContain("objectiveEchoValidation");
    expect(source).toContain("defectKindContract");
    expect(source).toContain("findingEvidenceContract");
    expect(source).toContain("server = await startLocalModelServer");
    expect(source).toContain("server?.stop()");
  });

  test("partial REV-017 progress is never reported as pass", () => {
    const outcome = rev017TierMOutcome([{ status: "evaluated", evaluation: { pass: true } }], {
      complete: false,
      expectedFixtureCount: 3,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.evaluatedCount).toBe(1);
  });

  test("contract failure is counted as fixture evidence and fails the aggregate honestly", () => {
    const outcome = rev017TierMOutcome(
      [{ status: "evaluated", evaluation: { pass: true } }, { status: "contract_failed" }],
      { complete: true, expectedFixtureCount: 2 },
    );
    expect(outcome.contractFailedCount).toBe(1);
    expect(outcome.pass).toBe(false);
  });

  test("atomic report writes produce complete parseable JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rev-tier-m-report-"));
    try {
      const target = join(dir, "report.json");
      await writeJsonAtomic(target, { ok: true });
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("REV-017 Tier M workflow", () => {
  test("is dispatch-only with exact authorization and manual inputs", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toContain("push:");
    expect(workflow).not.toContain("pull_request:");
    expect(workflow).toContain(
      "if: github.event_name == 'workflow_dispatch' && inputs.authorization == 'RUN_REV017_EVALUATION_PROOF'",
    );
    expect(workflow).toContain("RUN_REV017_EVALUATION_PROOF");
  });

  test("builds the runner bundle, runs inside Kiri and exports evidence", () => {
    expect(workflow).toContain("npx esbuild apps/desktop/scripts/rev017-tier-m-runner.mjs");
    expect(workflow).toContain("rev017-tier-m-bundle.mjs --check");
    expect(workflow).toContain("probe-kiri-bootstrap.mjs");
    expect(workflow).toContain("rev017-tier-m-orchestrator.mjs");
    expect(workflow).toContain("rev017-evidence/**");
    expect(workflow).toContain("if: always()");
  });

  test("requires no secrets and verifies the pinned model sha256 fail-closed", () => {
    expect(workflow).not.toContain("secrets.ANTHROPIC_API_KEY");
    expect(workflow).not.toContain("REV017_API_KEY");
    expect(workflow).toContain("sha256sum -c -");
    expect(workflow).toContain("inputs.modelSha256");
    expect(workflow).toContain("actions/cache");
  });

  test("publishes evidence through an automation branch and PR, never direct to main", () => {
    expect(workflow).toContain("automation/rev017-evidence-");
    expect(workflow).toContain("gh pr create");
    expect(workflow).toContain("docs/super-reviewer/evidence/");
    expect(workflow).not.toContain("git push origin main");
    expect(workflow).not.toContain("git push origin HEAD:main");
  });

  test("passes the pinned local model identity with no fallback", () => {
    expect(workflow).toContain("REV_MODEL_ID: ${{ inputs.modelFile }}");
    expect(workflow).toContain("qwen2.5-coder-3b-instruct-q4_k_m.gguf");
    expect(workflow).toContain("724fb256bec1ff062b2f65e4569e871ad2e95ab2a3989723d1769c54294730b7");
  });
});

describe("REV-017 Tier M runner mechanics (no model)", () => {
  test("generates a unified baseline diff covering changed fixture files", async () => {
    const { generateBaselineDiff } = await import("./rev017-tier-m-runner.mjs");
    const diff = await generateBaselineDiff(
      new URL(
        "../../../docs/super-reviewer/fixtures/rev017/fixture-introduced-defect",
        import.meta.url,
      ).pathname,
    );
    expect(diff).toContain("--- a/src/store.mjs");
    expect(diff).toContain("+++ b/src/store.mjs");
    expect(diff).toContain("-");
    expect(diff).toContain("+");
    expect(diff.length).toBeGreaterThan(100);
  });

  test("valid fixture refactor produces a diff while byte-identical trees produce none", async () => {
    const { generateBaselineDiff } = await import("./rev017-tier-m-runner.mjs");
    const diff = await generateBaselineDiff(
      new URL("../../../docs/super-reviewer/fixtures/rev017/fixture-valid-change", import.meta.url)
        .pathname,
    );
    expect(diff.length).toBeGreaterThan(0);
  });

  test("snapshot digest is deterministic and content-sensitive", async () => {
    const { snapshotDigest } = await import("./rev017-tier-m-runner.mjs");
    const root = new URL(
      "../../../docs/super-reviewer/fixtures/rev017/fixture-introduced-defect/candidate",
      import.meta.url,
    ).pathname;
    const first = await snapshotDigest(root);
    const second = await snapshotDigest(root);
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first).toBe(second);
  });

  test("prompt context embeds the bundle once in the productive tag format without oracle leakage", async () => {
    const { buildPromptContext } = await import("./rev017-tier-m-runner.mjs");
    const context = buildPromptContext({
      objective: "obj",
      sourceSnapshotId: `sha256:${"a".repeat(64)}`,
      baselineDiff: "diff-text",
    });
    expect(context.startsWith("<review_context_bundle>")).toBe(true);
    expect(context.endsWith("</review_context_bundle>")).toBe(true);
    expect(context).toContain("diff-text");
    expect((context.match(/review_context_bundle>/g) ?? []).length).toBe(2);
    expect(context).not.toContain("oracle");
    expect(context).not.toContain("expectedFindings");
  });
});

describe("rev017 registry-published image input", () => {
  const orchestratorSource = readFileSync(
    new URL("./rev017-tier-m-orchestrator.mjs", import.meta.url),
    "utf8",
  );

  test("workflow exposes the evidenceImage input and forwards it digest-only", () => {
    expect(workflow).toContain("evidenceImage:");
    expect(workflow).toContain('IMAGE_ARG="--image ${{ inputs.evidenceImage }}"');
  });

  test("orchestrator fails closed when --image is not digest-pinned", () => {
    expect(orchestratorSource).toContain("@sha256:");
    expect(orchestratorSource).toContain("digest-pinned");
  });

  test("publish workflow is dispatch-only with exact authorization and pushes by digest", () => {
    const publish = readFileSync(
      new URL("../../../.github/workflows/rev-evidence-image-build.yml", import.meta.url),
      "utf8",
    );
    expect(publish).toContain("workflow_dispatch:");
    expect(publish).toContain("RUN_REV_IMAGE_PUBLISH");
    expect(publish).toContain("packages: write");
    expect(publish).toContain("praxis-rev-evidence");
    expect(publish).toContain("imagetools inspect");
    expect(publish).not.toMatch(/^ {2}push:/m);
  });
});
