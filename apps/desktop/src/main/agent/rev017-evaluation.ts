// Shared REV-017 deterministic matching and strict Tier M acceptance rules.
// The scripts under apps/desktop/scripts re-export this module so the packaged
// smoke and the workflow harness evaluate findings with the same engine.

export type Rev017MatcherFinding = {
  file?: string | undefined;
  lineStart?: number | undefined;
  lineEnd?: number | undefined;
  kind?: string | undefined;
  category?: string | undefined;
  summary?: string | undefined;
  title?: string | undefined;
  detail?: string | undefined;
  evidence?: string | undefined;
  severity?: string | undefined;
  classification?: string | undefined;
  attribution?: string | undefined;
};

export type Rev017OracleRegion = {
  file: string;
  lineStart: number;
  lineEnd: number;
  kind: string;
  keywords?: string[];
};

export type Rev017Oracle = {
  acceptance?: {
    minLineOverlap?: number;
    minKeywordCoverage?: number;
    requireKindMatch?: boolean;
  };
  regions?: Rev017OracleRegion[];
};

function lineOverlapRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  if (end < start) return 0;
  const overlap = end - start + 1;
  const smallest = Math.min(aEnd - aStart + 1, bEnd - bStart + 1);
  return overlap / smallest;
}

function normalizeTokens(text: unknown): string[] {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2);
}

function kindMatches(expectedKind: string, finding: Rev017MatcherFinding): boolean {
  if (expectedKind === "any") return true;
  const expectedTokens = normalizeTokens(expectedKind);
  const findingTokens = new Set([
    ...normalizeTokens(finding.kind),
    ...normalizeTokens(finding.category),
    ...normalizeTokens(finding.summary),
    ...normalizeTokens(finding.title),
  ]);
  const hits = expectedTokens.filter((token) => findingTokens.has(token));
  return hits.length >= Math.min(2, expectedTokens.length);
}

function keywordCoverage(keywords: string[] | undefined, finding: Rev017MatcherFinding): number {
  if (!keywords || keywords.length === 0) return 1;
  const haystack = [
    finding.summary,
    finding.title,
    finding.detail,
    finding.evidence,
    finding.kind,
    finding.category,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const hits = keywords.filter((keyword) => haystack.includes(String(keyword).toLowerCase()));
  return hits.length / keywords.length;
}

export type Rev017RegionScore = {
  matches?: boolean | undefined;
  reason?: string | undefined;
  lineOverlap: number;
  keywordCoverage: number;
  kindMatch: boolean;
};

export function scoreFindingAgainstRegion(
  finding: Rev017MatcherFinding,
  region: Rev017OracleRegion,
): Rev017RegionScore {
  if (finding.file !== region.file) {
    return {
      matches: false,
      reason: "file mismatch",
      lineOverlap: 0,
      keywordCoverage: 0,
      kindMatch: false,
    };
  }
  const overlap = lineOverlapRatio(
    finding.lineStart ?? 0,
    finding.lineEnd ?? finding.lineStart ?? 0,
    region.lineStart,
    region.lineEnd,
  );
  const kind = kindMatches(region.kind, finding);
  const coverage = keywordCoverage(region.keywords, finding);
  return { lineOverlap: overlap, kindMatch: kind, keywordCoverage: coverage };
}

export function matchFindingsToOracle(findings: Rev017MatcherFinding[], oracle: Rev017Oracle) {
  const acceptance = oracle.acceptance ?? {};
  const minLineOverlap = acceptance.minLineOverlap ?? 0.5;
  const minKeywordCoverage = acceptance.minKeywordCoverage ?? 0.5;
  const requireKindMatch = acceptance.requireKindMatch !== false;

  return (oracle.regions ?? []).map((region) => {
    let best:
      | (ReturnType<typeof scoreFindingAgainstRegion> & {
          rank: number;
          matches: boolean;
          finding: Rev017MatcherFinding;
        })
      | null = null;
    for (const finding of findings) {
      const score = scoreFindingAgainstRegion(finding, region);
      const matches =
        score.lineOverlap >= minLineOverlap &&
        score.keywordCoverage >= minKeywordCoverage &&
        (!requireKindMatch || score.kindMatch);
      const rank = score.lineOverlap + score.keywordCoverage + (score.kindMatch ? 1 : 0);
      if (!best || rank > best.rank) {
        best = { ...score, rank, matches, finding };
      }
    }
    return { region, best, matched: Boolean(best?.matches) };
  });
}

export function evaluateFixtureOutcome({
  kind,
  oracle,
  findings,
  baselineCompared,
}: {
  kind: string;
  oracle: Rev017Oracle;
  findings: Rev017MatcherFinding[];
  baselineCompared: boolean;
}) {
  const failures: string[] = [];
  const matches = matchFindingsToOracle(findings, oracle);
  const confirmed = findings.filter((finding) => finding.classification === "confirmed");

  if (kind === "introduced_defect") {
    for (const match of matches) {
      if (!match.matched) {
        failures.push(
          `expected finding in ${match.region.file}:${match.region.lineStart}-${match.region.lineEnd} not detected (false negative)`,
        );
      }
    }
    const unsupported = findings.filter((finding) => finding.classification === "unsupported");
    if (unsupported.length > 0) {
      failures.push(`${unsupported.length} unsupported finding(s) reported`);
    }
  }

  if (kind === "valid_change") {
    const invented = confirmed;
    if (invented.length > 0) {
      failures.push(
        `${invented.length} invented confirmed finding(s) on a valid change (false positive)`,
      );
    }
    const unsupported = findings.filter((finding) => finding.classification === "unsupported");
    if (unsupported.length > 0) {
      failures.push(`${unsupported.length} unsupported finding(s) reported`);
    }
  }

  if (kind === "preexisting_defect") {
    for (const finding of confirmed) {
      if (finding.attribution === "candidate" && !baselineCompared) {
        failures.push(
          `pre-existing defect attributed to candidate without baseline comparison: ${finding.file}:${finding.lineStart}`,
        );
      }
    }
  }

  return { pass: failures.length === 0, failures, matches };
}

const STRICT_KINDS = new Set(["introduced_defect", "valid_change", "preexisting_defect"]);

function toStrictMatcherFinding(finding: Rev017MatcherFinding): Rev017MatcherFinding {
  return {
    file: finding.file,
    lineStart: finding.lineStart,
    lineEnd: finding.lineEnd,
    kind: finding.kind,
    detail: `${finding.title ?? ""} ${finding.detail ?? ""}`.trim(),
    severity: finding.severity,
    classification: finding.classification ?? "hypothesis",
    attribution: finding.attribution,
    evidence: finding.evidence,
    title: finding.title,
  };
}

/** Strict Tier M acceptance rules fixed before execution. */
export function evaluateTierMOutcome({
  kind,
  oracle,
  findings,
  baselineCompared,
  unsupportedCount = 0,
}: {
  kind: string;
  oracle: Rev017Oracle;
  findings: Rev017MatcherFinding[];
  baselineCompared: boolean;
  unsupportedCount?: number;
}) {
  if (!STRICT_KINDS.has(kind)) throw new Error(`unknown fixture kind: ${kind}`);
  const violations: string[] = [];
  const matcherFindings = (findings ?? []).map(toStrictMatcherFinding);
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
