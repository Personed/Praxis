import { describe, expect, it } from "vitest";

import {
  parseReviewerChildOutput,
  reviewerObjectivesEquivalent,
  reviewerOutputContractPrompt,
} from "./reviewer-child-output";

const sourceSnapshotId = `sha256:${"a".repeat(64)}`;

function validOutput(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    summary: "One hypothesis found",
    scope: {
      objective: "review objective",
      sourceSnapshotId,
      baseline: { status: "unavailable", reason: "not_git" },
    },
    findings: [
      {
        title: "Store loses state",
        severity: "high",
        file: "src/store.mjs",
        lineStart: 4,
        lineEnd: 8,
        kind: "persistence regression",
        detail: "The saved value is overwritten before commit.",
        evidence: "write happens before load completes",
        expectedBehavior: "State persists across reload",
        observedBehavior: "State is discarded",
        condition: "When a reload races the first write",
        impact: "User data appears lost",
        classification: "hypothesis",
        attribution: "candidate",
      },
    ],
    unsupportedHypotheses: [
      {
        title: "Cache may be stale",
        detail: "No cache implementation is present in the snapshot",
        reason: "Insufficient evidence",
      },
    ],
    limitations: ["Read-only static review; no reproduction test was run"],
    ...overrides,
  });
}

describe("reviewer child output parser", () => {
  it("parses strict hypothesis-only reviewer output", () => {
    const parsed = parseReviewerChildOutput(validOutput());
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]).toMatchObject({
      classification: "hypothesis",
      file: "src/store.mjs",
      lineStart: 4,
      lineEnd: 8,
    });
    expect(parsed.unsupportedHypotheses).toHaveLength(1);
    expect(parsed.limitations).toEqual(["Read-only static review; no reproduction test was run"]);
  });

  it("accepts one exactly fenced JSON object", () => {
    const parsed = parseReviewerChildOutput(`\n\`\`\`json\n${validOutput()}\n\`\`\`\n`);
    expect(parsed.summary).toBe("One hypothesis found");
  });

  it.each([
    ["empty output", ""],
    ["prose instead of JSON", "review completed without issues"],
    ["prose around JSON", `before\n${validOutput()}\nafter`],
    ["malformed JSON", "{not json"],
  ])("fails closed for %s", (_name, text) => {
    expect(() => parseReviewerChildOutput(text)).toThrow(/valid JSON|structured contract/);
  });

  it("rejects confirmed findings because Slice 1 records no reproduction", () => {
    const value = JSON.parse(validOutput()) as {
      findings: Array<{ classification: string }>;
    };
    const finding = value.findings[0];
    if (!finding) throw new Error("missing finding fixture");
    finding.classification = "confirmed";
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/structured contract/);
  });

  it.each([
    "/etc/passwd",
    "../outside.mjs",
    "src/../outside.mjs",
    "C:/tmp/file.mjs",
  ])("rejects non snapshot-relative finding path %s", (file) => {
    const value = JSON.parse(validOutput()) as {
      findings: Array<{ file: string }>;
    };
    const finding = value.findings[0];
    if (!finding) throw new Error("missing finding fixture");
    finding.file = file;
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/structured contract/);
  });

  it("rejects unknown fields instead of silently dropping them", () => {
    const value = JSON.parse(validOutput()) as Record<string, unknown>;
    value.unverifiedClaim = "fabricated";
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/structured contract/);
  });

  it("rejects defect kinds outside the controlled vocabulary", () => {
    const value = JSON.parse(validOutput()) as {
      findings: Array<{ kind: string }>;
    };
    const finding = value.findings[0];
    if (!finding) throw new Error("missing finding fixture");
    finding.kind = "code change";
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/structured contract/);
  });

  it("rejects findings without concrete evidence", () => {
    const value = JSON.parse(validOutput()) as {
      findings: Array<{ evidence?: string }>;
    };
    const finding = value.findings[0];
    if (!finding) throw new Error("missing finding fixture");
    delete finding.evidence;
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/structured contract/);
  });

  it("rejects inverted line ranges", () => {
    const value = JSON.parse(validOutput()) as {
      findings: Array<{ lineStart: number; lineEnd: number }>;
    };
    const finding = value.findings[0];
    if (!finding) throw new Error("missing finding fixture");
    finding.lineStart = 9;
    finding.lineEnd = 4;
    expect(() => parseReviewerChildOutput(JSON.stringify(value))).toThrow(/lineEnd/);
  });
});

describe("reviewer objective echo validation", () => {
  it("accepts whitespace, case, and punctuation-only differences", () => {
    expect(
      reviewerObjectivesEquivalent(
        "Review the snapshot: identify defects, carefully!",
        " review   THE snapshot identify DEFECTS carefully ",
      ),
    ).toBe(true);
  });

  it("rejects omitted or truncated objective text", () => {
    const objective = "Review the immutable source snapshot. Identify supported defects.";
    expect(reviewerObjectivesEquivalent(objective, "Review the immutable source snapshot.")).toBe(
      false,
    );
    expect(reviewerObjectivesEquivalent(objective, "Identify supported defects.")).toBe(false);
  });

  it("instructs the reviewer to copy the objective exactly", () => {
    expect(reviewerOutputContractPrompt()).toContain("Copy the admitted review objective");
    expect(reviewerOutputContractPrompt()).toContain("omitting or summarizing the objective");
  });

  it("declares the closed defect-kind taxonomy and presumption of innocence", () => {
    const prompt = reviewerOutputContractPrompt();
    expect(prompt).toContain("closed controlled vocabulary");
    expect(prompt).toContain("persistence regression = data loss, overwrite");
    expect(prompt).toContain('controlled label before " = " verbatim, never the description');
    expect(prompt).toContain('is always "persistence regression"');
    expect(prompt).toContain("purely computational wrong values or control flow");
    expect(prompt).toContain('"other defect" is the last resort');
    expect(prompt).toContain("Never invent hyphenated or descriptive kinds");
    expect(prompt).toContain("when multiple kinds apply, choose the most specific one");
    expect(prompt).toContain("Start with sourceSnapshot.baselineDiff");
    expect(prompt).toContain("unified-diff hunks identify exactly which content changed");
    expect(prompt).toContain("Use the read, grep, find, and ls tools");
    expect(prompt).toContain("manifestEntries and gitChanges are navigation metadata only");
    expect(prompt).toContain("not file content or evidence");
    expect(prompt).toContain("For each candidate observation, answer yes/no");
    expect(prompt).toContain(
      "Does this exact changed or added content cause user-visible incorrect behavior when the code runs or the change is used?",
    );
    expect(prompt).toContain("Emit a finding only when the answer is yes");
    expect(prompt).toContain(
      "File existence, git tracking, staging, or absence from baseline is workspace state, never behavior",
    );
    expect(prompt).toContain(
      "Inert content such as plain text, comments, or data files without consumers",
    );
    expect(prompt).toContain(
      "impact would not describe user-visible incorrect behavior, omit the finding",
    );
    expect(prompt).toContain(
      "Evidence must quote changed or added file CONTENT from the diff hunks",
    );
    expect(prompt).toContain("concrete causal mechanism");
    expect(prompt).toContain("Presume the candidate is correct");
    expect(prompt).toContain(
      "speculative, stylistic, hypothetical, or merely possible issues are not findings",
    );
    expect(prompt).toContain("Use unsupportedHypotheses only for specific uncertainty");
    expect(prompt).toContain("EXAMPLE — not part of the review input");
    expect(prompt).toContain("src/cache-store.mjs");
    expect(prompt).toContain("Decision step: yes — the removed merge causes persisted entries");
    expect(prompt).toContain('"kind":"persistence regression"');
    expect(prompt).toContain("Correct discard example");
    expect(prompt).toContain("notes.md");
    expect(prompt).toContain(
      "Decision step: no — that inert plain text causes no incorrect behavior",
    );
    expect(prompt).toContain("final output contains no finding for notes.md");
    expect(prompt).toContain("Do not copy this example into your actual output");
    expect(prompt).not.toContain("untracked.txt\\nuntracked content");
  });
});
