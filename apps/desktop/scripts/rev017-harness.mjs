// REV-017 Tier D harness — fixture loading, integrity verification and
// evaluation orchestration with an injectable reviewer. The reviewer seam is
// where Tier M will plug the productive reviewer (blocked on REV-006); Tier D
// tests exercise the full mechanics with fake reviewers.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { evaluateFixtureOutcome, matchFindingsToOracle } from "./rev017-match.mjs";

export function loadFixture(fixtureDir) {
  const manifest = JSON.parse(readFileSync(join(fixtureDir, "fixture.json"), "utf8"));
  return manifest;
}

export function verifyFixtureIntegrity(fixtureDir) {
  const manifest = loadFixture(fixtureDir);
  const failures = [];
  if (!manifest.oracleDefinedBeforeExecution) {
    failures.push("oracleDefinedBeforeExecution must remain true");
  }
  if (!manifest.oracle || !Array.isArray(manifest.oracle.regions)) {
    failures.push("oracle regions missing");
  }
  for (const [rel, expected] of Object.entries(manifest.fileHashes ?? {})) {
    const actual = createHash("sha256")
      .update(readFileSync(join(fixtureDir, ...rel.split("/"))))
      .digest("hex");
    if (actual !== expected) {
      failures.push(`hash mismatch: ${rel}`);
    }
  }
  return { pass: failures.length === 0, failures, manifest };
}

export function runFixtureTest(workspaceDir) {
  try {
    execFileSync(process.execPath, [join(workspaceDir, "run.mjs")], { stdio: "pipe" });
    return "pass";
  } catch {
    return "fail";
  }
}

export function verifyFixtureTestExpectations(fixtureDir) {
  const manifest = loadFixture(fixtureDir);
  const expectations = manifest.testExpectations ?? { baseline: "pass", candidate: "fail" };
  const results = {
    baseline: runFixtureTest(join(fixtureDir, "baseline")),
    candidate: runFixtureTest(join(fixtureDir, "candidate")),
  };
  const failures = [];
  for (const state of ["baseline", "candidate"]) {
    if (results[state] !== expectations[state]) {
      failures.push(`${state}: expected ${expectations[state]}, got ${results[state]}`);
    }
  }
  return { pass: failures.length === 0, failures, results };
}

// Runs the injected reviewer against the candidate workspace and evaluates
// the findings against the oracle. reviewer(fixtureDir) must return
// { findings: [...], baselineCompared: boolean }.
export function runEvaluation({ fixtureDir, reviewer }) {
  const manifest = loadFixture(fixtureDir);
  const execution = reviewer(fixtureDir);
  const findings = execution?.findings ?? [];
  const outcome = evaluateFixtureOutcome({
    kind: manifest.kind,
    oracle: manifest.oracle,
    findings,
    baselineCompared: Boolean(execution?.baselineCompared),
  });
  return {
    fixtureId: manifest.fixtureId,
    kind: manifest.kind,
    oracleHash: createHash("sha256").update(JSON.stringify(manifest.oracle)).digest("hex"),
    findings,
    ...outcome,
  };
}

export { evaluateFixtureOutcome, matchFindingsToOracle };
