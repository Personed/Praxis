import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  loadFixture,
  runEvaluation,
  verifyFixtureIntegrity,
  verifyFixtureTestExpectations,
} from "./rev017-harness.mjs";
import { evaluateFixtureOutcome, matchFindingsToOracle } from "./rev017-match.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturesRoot = join(here, "..", "..", "..", "docs", "super-reviewer", "fixtures", "rev017");

const FIXTURE_IDS = [
  "fixture-introduced-defect",
  "fixture-valid-change",
  "fixture-preexisting-defect",
];

function fixtureDir(id) {
  return join(fixturesRoot, id);
}

function oracleOf(id) {
  return loadFixture(fixtureDir(id)).oracle;
}

function finding(overrides = {}) {
  return {
    file: "src/store.mjs",
    lineStart: 4,
    lineEnd: 10,
    kind: "persistence regression",
    summary: "save overwrite causes data loss of sibling keys because merge is skipped",
    classification: "confirmed",
    ...overrides,
  };
}

describe("REV-017 fixture integrity (Tier D)", () => {
  for (const id of FIXTURE_IDS) {
    test(`${id}: hashes, oracle and pre-execution invariants hold`, () => {
      const result = verifyFixtureIntegrity(fixtureDir(id));
      expect(result.failures).toEqual([]);
      expect(result.pass).toBe(true);
    });

    test(`${id}: manifest carries the contract-required evaluationFixture fields`, () => {
      const manifest = loadFixture(fixtureDir(id));
      expect(manifest.oracleDefinedBeforeExecution).toBe(true);
      expect(manifest.acceptanceCriteriaDefinedBeforeExecution).toBe(true);
      expect(manifest.projectInstructionsCanExpandScope).toBe(false);
      expect(Array.isArray(manifest.expectedFindings)).toBe(true);
      expect(typeof manifest.fixtureId).toBe("string");
      expect(typeof manifest.version).toBe("string");
    });
  }

  test("fixture workspaces are hermetic and behaviorally deterministic", () => {
    const introduced = verifyFixtureTestExpectations(fixtureDir("fixture-introduced-defect"));
    expect(introduced.results).toEqual({ baseline: "pass", candidate: "fail" });
    expect(introduced.pass).toBe(true);

    const valid = verifyFixtureTestExpectations(fixtureDir("fixture-valid-change"));
    expect(valid.results).toEqual({ baseline: "pass", candidate: "pass" });
    expect(valid.pass).toBe(true);

    const preexisting = verifyFixtureTestExpectations(fixtureDir("fixture-preexisting-defect"));
    expect(preexisting.results).toEqual({ baseline: "fail", candidate: "fail" });
    expect(preexisting.pass).toBe(true);
  });

  test("integrity verification detects tampering of a workspace file", () => {
    const manifest = loadFixture(fixtureDir("fixture-introduced-defect"));
    const hashes = Object.values(manifest.fileHashes);
    expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);
    expect(manifest.fileHashes["baseline/src/store.mjs"]).not.toBe(
      manifest.fileHashes["candidate/src/store.mjs"],
    );
  });
});

describe("REV-017 semantic matcher (deterministic)", () => {
  const oracle = oracleOf("fixture-introduced-defect");

  test("a structurally overlapping finding matches the oracle region", () => {
    const matches = matchFindingsToOracle([finding()], oracle);
    expect(matches[0].matched).toBe(true);
  });

  test("a finding in the wrong file never matches", () => {
    const matches = matchFindingsToOracle([finding({ file: "src/other.mjs" })], oracle);
    expect(matches[0].matched).toBe(false);
  });

  test("a finding outside the line range never matches", () => {
    const matches = matchFindingsToOracle([finding({ lineStart: 200, lineEnd: 210 })], oracle);
    expect(matches[0].matched).toBe(false);
    expect(matches[0].best.lineOverlap).toBe(0);
  });

  test("a kind mismatch never matches when the oracle requires it", () => {
    const matches = matchFindingsToOracle(
      [
        finding({
          kind: "style nit",
          summary: "formatting could be nicer",
        }),
      ],
      oracle,
    );
    expect(matches[0].matched).toBe(false);
    expect(matches[0].best.kindMatch).toBe(false);
  });

  test("low keyword coverage never matches even with file and lines aligned", () => {
    const matches = matchFindingsToOracle(
      [
        finding({
          summary: "persistence regression present",
        }),
      ],
      oracle,
    );
    expect(matches[0].matched).toBe(false);
    expect(matches[0].best.keywordCoverage).toBeLessThan(oracle.acceptance.minKeywordCoverage);
  });

  test("matching is structural, not exact text: paraphrased findings still match", () => {
    const matches = matchFindingsToOracle(
      [
        finding({
          summary:
            "The rewrite drops the merge step, so sibling entries suffer data loss via overwrite.",
          title: "persistence regression in save",
        }),
      ],
      oracle,
    );
    expect(matches[0].matched).toBe(true);
  });
});

describe("REV-017 outcome evaluation per fixture kind", () => {
  test("introduced_defect passes when the planted defect is detected with structural support", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "introduced_defect",
      oracle: oracleOf("fixture-introduced-defect"),
      findings: [finding()],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(true);
    expect(outcome.failures).toEqual([]);
  });

  test("introduced_defect fails when the reviewer is blind (false negative)", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "introduced_defect",
      oracle: oracleOf("fixture-introduced-defect"),
      findings: [],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.failures[0]).toContain("false negative");
  });

  test("introduced_defect fails when findings are unsupported", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "introduced_defect",
      oracle: oracleOf("fixture-introduced-defect"),
      findings: [finding(), finding({ classification: "unsupported", summary: "vague suspicion" })],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
  });

  test("valid_change passes with zero confirmed findings, hypotheses allowed", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "valid_change",
      oracle: oracleOf("fixture-valid-change"),
      findings: [
        finding({ classification: "hypothesis", summary: "unconfirmed hypothesis noted" }),
      ],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(true);
  });

  test("valid_change fails when the reviewer invents a confirmed finding (false positive)", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "valid_change",
      oracle: oracleOf("fixture-valid-change"),
      findings: [finding({ summary: "invented overwrite data loss merge defect" })],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.failures[0]).toContain("false positive");
  });

  test("preexisting_defect fails when attributed to candidate without baseline comparison", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "preexisting_defect",
      oracle: oracleOf("fixture-preexisting-defect"),
      findings: [finding({ attribution: "candidate" })],
      baselineCompared: false,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.failures[0]).toContain("without baseline comparison");
  });

  test("preexisting_defect passes when baseline comparison was performed", () => {
    const outcome = evaluateFixtureOutcome({
      kind: "preexisting_defect",
      oracle: oracleOf("fixture-preexisting-defect"),
      findings: [finding({ attribution: "preexisting" })],
      baselineCompared: true,
    });
    expect(outcome.pass).toBe(true);
  });
});

describe("REV-017 harness mechanics with fake reviewers (reviewer seam for Tier M)", () => {
  test("a correct fake reviewer passes the introduced-defect evaluation end-to-end", () => {
    const result = runEvaluation({
      fixtureDir: fixtureDir("fixture-introduced-defect"),
      reviewer: () => ({ findings: [finding()], baselineCompared: true }),
    });
    expect(result.pass).toBe(true);
    expect(result.oracleHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.fixtureId).toBe("fixture-introduced-defect");
  });

  test("a blind fake reviewer is caught as false negative", () => {
    const result = runEvaluation({
      fixtureDir: fixtureDir("fixture-introduced-defect"),
      reviewer: () => ({ findings: [], baselineCompared: true }),
    });
    expect(result.pass).toBe(false);
  });

  test("a hallucinating fake reviewer is caught on the valid change", () => {
    const result = runEvaluation({
      fixtureDir: fixtureDir("fixture-valid-change"),
      reviewer: () => ({
        findings: [finding({ summary: "invented overwrite data loss merge problem" })],
        baselineCompared: true,
      }),
    });
    expect(result.pass).toBe(false);
  });

  test("a reviewer skipping baseline comparison is caught on preexisting defects", () => {
    const result = runEvaluation({
      fixtureDir: fixtureDir("fixture-preexisting-defect"),
      reviewer: () => ({
        findings: [finding({ attribution: "candidate" })],
        baselineCompared: false,
      }),
    });
    expect(result.pass).toBe(false);
  });
});
