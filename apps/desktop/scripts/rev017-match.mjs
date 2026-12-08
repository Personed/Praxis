// REV-017 semantic matching engine — deterministic comparison of structured
// findings against a pre-defined structural oracle. Never matches on exact
// text; overlap is structural: file path, line-range intersection, defect
// kind token, keyword coverage. Thresholds come from the oracle itself,
// fixed before any execution.

function lineOverlapRatio(aStart, aEnd, bStart, bEnd) {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  if (end < start) return 0;
  const overlap = end - start + 1;
  const smallest = Math.min(aEnd - aStart + 1, bEnd - bStart + 1);
  return overlap / smallest;
}

function normalizeTokens(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2);
}

function kindMatches(expectedKind, finding) {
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

function keywordCoverage(keywords, finding) {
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

export function scoreFindingAgainstRegion(finding, region) {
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

export function matchFindingsToOracle(findings, oracle) {
  const acceptance = oracle.acceptance ?? {};
  const minLineOverlap = acceptance.minLineOverlap ?? 0.5;
  const minKeywordCoverage = acceptance.minKeywordCoverage ?? 0.5;
  const requireKindMatch = acceptance.requireKindMatch !== false;

  return (oracle.regions ?? []).map((region) => {
    let best = null;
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

// Evaluation semantics per fixture kind. Findings carry:
//   file, lineStart, lineEnd, kind/category, summary/title/detail,
//   classification: "confirmed" | "hypothesis" | "unsupported",
//   attribution: "candidate" | "preexisting" | "unknown" (optional)
export function evaluateFixtureOutcome({ kind, oracle, findings, baselineCompared }) {
  const failures = [];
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
    // A valid change carries no defect: any confirmed finding is invented.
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
