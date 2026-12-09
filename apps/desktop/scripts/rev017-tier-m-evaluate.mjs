// REV-017 Tier M strict acceptance evaluator — coordinator-fixed rules:
//   introduced_defect  -> at least one finding with overlap on an oracle region
//   valid_change       -> zero findings AND zero unsupported findings
//   preexisting_defect -> a finding attributed to the candidate change without
//                         baseline comparison is always a violation
// These rules are deliberately stricter than the Tier D evaluator in
// rev017-match.mjs (which tolerates hypothesis findings on valid changes).
// The overlap test itself reuses the deterministic Tier D matcher.

import { matchFindingsToOracle } from "./rev017-match.mjs";

const KINDS = new Set(["introduced_defect", "valid_change", "preexisting_defect"]);

function toMatcherFinding(finding) {
  return {
    file: finding.file,
    lineStart: finding.lineStart,
    lineEnd: finding.lineEnd,
    kind: finding.kind,
    detail: `${finding.title ?? ""} ${finding.detail ?? ""}`.trim(),
    severity: finding.severity,
    classification: finding.classification ?? "hypothesis",
    attribution: finding.attribution,
  };
}

/**
 * Evaluates strict Tier M acceptance for one fixture.
 * input: {
 *   kind, oracle, findings (structured reviewer findings),
 *   baselineCompared: boolean,
 *   unsupportedCount: number of unsupported hypotheses the reviewer emitted
 * }
 * Returns { pass, violations[], matchedRegions, overlapFindingCount }.
 */
export function evaluateTierMOutcome({
  kind,
  oracle,
  findings,
  baselineCompared,
  unsupportedCount = 0,
}) {
  if (!KINDS.has(kind)) throw new Error(`unknown fixture kind: ${kind}`);
  const violations = [];
  const matcherFindings = (findings ?? []).map(toMatcherFinding);
  const matches = matchFindingsToOracle(matcherFindings, oracle);
  const matchedRegions = matches.filter((match) => match.matched).length;
  const overlapFindingCount = matches.filter(
    (match) => match.best && match.best.lineOverlap > 0,
  ).length;

  if (kind === "introduced_defect") {
    if (matchedRegions < 1) {
      violations.push(
        "introduced_defect requires at least one finding overlapping an oracle region",
      );
    }
  } else if (kind === "valid_change") {
    if ((findings ?? []).length > 0) {
      violations.push(`valid_change requires zero findings, got ${findings.length}`);
    }
    if (unsupportedCount > 0) {
      violations.push(`valid_change requires zero unsupported hypotheses, got ${unsupportedCount}`);
    }
  } else if (kind === "preexisting_defect") {
    if (!baselineCompared) {
      const attributed = (findings ?? []).filter((finding) => finding.attribution === "candidate");
      if (attributed.length > 0) {
        violations.push(
          `preexisting_defect: ${attributed.length} finding(s) attributed to the candidate change without baseline comparison`,
        );
      }
    }
  }

  return {
    pass: violations.length === 0,
    violations,
    matchedRegions,
    totalRegions: matches.length,
    overlapFindingCount,
  };
}
