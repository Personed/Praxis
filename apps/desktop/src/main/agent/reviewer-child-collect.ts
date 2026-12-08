import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import { ReviewAssessmentStore } from "./review-assessment-store";
import type { ReviewExecutionScope } from "./review-execution-store";
import { ReviewFindingStore } from "./review-finding-store";
import { parseReviewerChildOutput } from "./reviewer-child-output";

export type CollectedReviewerChildOutput = {
  normalizedOutput: string;
  summary: string;
  findingIds: string[];
};

function summaryWithLimitations(summary: string, limitations: readonly string[]): string {
  if (limitations.length === 0) return summary;
  return `${summary}\n\nLimitations:\n${limitations.map((limitation) => `- ${limitation}`).join("\n")}`;
}

function containsPath(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function fileCoversLine(path: string, lineEnd: number): Promise<boolean> {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  let lineNumber = 0;
  try {
    for await (const _line of lines) {
      lineNumber += 1;
      if (lineNumber >= lineEnd) return true;
    }
    return false;
  } finally {
    lines.close();
    input.destroy();
  }
}

async function validateFindingLocations(
  snapshotRoot: string,
  findings: ReadonlyArray<{ file: string; lineEnd: number }>,
): Promise<void> {
  const realRoot = await realpath(resolve(snapshotRoot));
  for (const finding of findings) {
    const resolved = resolve(realRoot, finding.file);
    if (!containsPath(realRoot, resolved)) {
      throw new Error("Reviewer finding location escapes the reviewed source snapshot");
    }
    const realLocation = await realpath(resolved).catch(() => undefined);
    if (!realLocation || !containsPath(realRoot, realLocation)) {
      throw new Error("Reviewer finding location does not exist inside the reviewed snapshot");
    }
    if (!(await stat(realLocation)).isFile()) {
      throw new Error("Reviewer finding location is not a snapshot file");
    }
    if (!(await fileCoversLine(realLocation, finding.lineEnd))) {
      throw new Error("Reviewer finding line range exceeds the reviewed snapshot file");
    }
  }
}

/** Converts strict reviewer output into host-owned ledger facts; malformed output throws. */
export async function collectReviewerChildOutput(
  scope: ReviewExecutionScope,
  input: { text: string; objective: string; baseline: unknown; sourceContentDirectory: string },
): Promise<CollectedReviewerChildOutput> {
  const parsed = parseReviewerChildOutput(input.text);
  if (parsed.scope.sourceSnapshotId !== scope.sourceSnapshotId) {
    throw new Error("Reviewer child output does not match the reviewed source snapshot");
  }
  if (parsed.scope.objective !== input.objective) {
    throw new Error("Reviewer child output does not preserve the admitted review objective");
  }
  if (!isDeepStrictEqual(parsed.scope.baseline, input.baseline)) {
    throw new Error("Reviewer child output does not preserve the reviewed source baseline");
  }
  await validateFindingLocations(input.sourceContentDirectory, parsed.findings);

  const findings = new ReviewFindingStore();
  const findingIds: string[] = [];
  parsed.findings.forEach((finding, index) => {
    const findingId = `reviewer-finding-${index + 1}`;
    findings.recordFinding(scope, {
      findingId,
      title: finding.title,
      locations: [{ path: finding.file, startLine: finding.lineStart, endLine: finding.lineEnd }],
      expectedBehavior: finding.expectedBehavior,
      observedBehavior: finding.observedBehavior,
      condition: finding.condition,
      impact: finding.impact,
      severity: finding.severity,
      confidence: "hypothesis",
      reproductionTestIds: [],
      evidenceArtifactIds: [],
    });
    findingIds.push(findingId);
  });

  new ReviewAssessmentStore().recordAssessment(scope, {
    id: "reviewer-child-assessment-1",
    afterSequence: 0,
    assessment: {
      reviewVerdict: findingIds.length > 0 ? "hypotheses_only" : "inconclusive",
      coverageStatus: "partial",
      testVerdict: "not_run",
      evidenceStatus: "incomplete",
    },
  });

  const normalizedOutput = `${JSON.stringify(
    {
      ...parsed,
      findings: parsed.findings.map((finding, index) => ({
        findingId: findingIds[index],
        ...finding,
      })),
    },
    null,
    2,
  )}\n`;
  return {
    normalizedOutput,
    summary: summaryWithLimitations(parsed.summary, parsed.limitations),
    findingIds,
  };
}
