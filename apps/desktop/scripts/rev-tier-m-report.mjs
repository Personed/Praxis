// Shared incremental reporting helpers for the REV Tier M lanes. Reports are
// rewritten atomically after every fixture so an orchestrator timeout can never
// erase evidence already produced by completed fixtures.

import { rename, writeFile } from "node:fs/promises";

export async function writeJsonAtomic(path, value) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporaryPath, path);
}

export function rev017TierMOutcome(fixtures, { complete, expectedFixtureCount }) {
  const evaluated = fixtures.filter((fixture) => fixture.status === "evaluated");
  const outcome = {
    evaluatedCount: evaluated.length,
    passedCount: evaluated.filter((fixture) => fixture.evaluation?.pass).length,
    failedCount: evaluated.filter((fixture) => fixture.evaluation && !fixture.evaluation.pass)
      .length,
    infrastructureFailedCount: fixtures.filter(
      (fixture) => fixture.status === "infrastructure_failed",
    ).length,
    contractFailedCount: fixtures.filter((fixture) => fixture.status === "contract_failed").length,
  };
  outcome.pass =
    complete === true &&
    fixtures.length === expectedFixtureCount &&
    outcome.evaluatedCount === fixtures.length &&
    outcome.failedCount === 0 &&
    outcome.infrastructureFailedCount === 0 &&
    outcome.contractFailedCount === 0 &&
    fixtures.length > 0;
  return outcome;
}

export function revE2eTierMOutcome(fixtures, { complete, expectedFixtureCount }) {
  const evaluatedCount = fixtures.filter((fixture) => fixture.status === "evaluated").length;
  const outcome = {
    evaluatedCount,
    passedCount: fixtures.filter((fixture) => fixture.pass === true).length,
    infrastructureFailedCount: fixtures.filter(
      (fixture) => fixture.status === "infrastructure_failed",
    ).length,
    contractFailedCount: fixtures.filter((fixture) => fixture.status === "contract_failed").length,
  };
  outcome.pass =
    complete === true &&
    fixtures.length === expectedFixtureCount &&
    outcome.evaluatedCount === fixtures.length &&
    outcome.passedCount === fixtures.length &&
    fixtures.length > 0;
  return outcome;
}
