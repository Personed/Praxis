import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline";

import { z } from "zod";

const nonEmpty = z.string().refine((value) => value.trim().length > 0, {
  message: "value must not be empty",
});
const severitySchema = z.enum(["critical", "high", "medium", "low", "info"]);
const attributionSchema = z.enum(["candidate", "preexisting", "unknown"]);

export const REVIEWER_DEFECT_KINDS = [
  "persistence regression",
  "logic error",
  "security regression",
  "input validation error",
  "concurrency error",
  "resource leak",
  "performance regression",
  "compatibility regression",
  "other defect",
] as const;

const defectKindSchema = z.enum(REVIEWER_DEFECT_KINDS);

const REVIEWER_DEFECT_KIND_GUIDANCE = [
  "persistence regression = data loss, overwrite, corruption, durability, or state-merge mistakes",
  "logic error = incorrect computation, control flow, boundary, or state transition behavior",
  "security regression = missing validation, authorization, escaping, sanitization, or exposure of protected data",
  "input validation error = malformed input accepted or valid input rejected",
  "concurrency error = race, deadlock, atomicity, or ordering violation",
  "resource leak = unclosed handles, listeners, processes, or unbounded retention",
  "performance regression = material time, memory, or complexity regression",
  "compatibility regression = breakage of an established API, format, protocol, or behavior contract",
  "other defect = only when no controlled category fits",
];

function validSnapshotRelativePath(path: string): boolean {
  return (
    path.trim().length > 0 &&
    !/[\\:]/.test(path) &&
    !path.startsWith("/") &&
    path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..")
  );
}

const findingSchema = z
  .object({
    title: nonEmpty,
    severity: severitySchema,
    file: nonEmpty.refine(validSnapshotRelativePath, {
      message: "finding file must be a snapshot-relative path",
    }),
    lineStart: z.number().int().min(1),
    lineEnd: z.number().int().min(1),
    kind: defectKindSchema,
    detail: nonEmpty,
    evidence: nonEmpty,
    expectedBehavior: nonEmpty,
    observedBehavior: nonEmpty,
    condition: nonEmpty,
    impact: nonEmpty,
    classification: z.literal("hypothesis"),
    attribution: attributionSchema.optional(),
  })
  .strict();

const baselineSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available"), reference: nonEmpty }).strict(),
  z
    .object({
      status: z.literal("unavailable"),
      reason: z.enum(["no_git_head", "not_git"]),
    })
    .strict(),
]);

const unsupportedHypothesisSchema = z
  .object({
    title: nonEmpty,
    detail: nonEmpty,
    reason: nonEmpty,
  })
  .strict();

const reviewerOutputSchema = z
  .object({
    schemaVersion: z.literal(1),
    summary: nonEmpty,
    scope: z
      .object({
        objective: nonEmpty,
        sourceSnapshotId: z.string().regex(/^sha256:[0-9a-f]{64}$/),
        baseline: baselineSchema,
      })
      .strict(),
    findings: z.array(findingSchema),
    unsupportedHypotheses: z.array(unsupportedHypothesisSchema),
    limitations: z.array(nonEmpty),
  })
  .strict()
  .superRefine((value, context) => {
    value.findings.forEach((finding, index) => {
      if (finding.lineEnd < finding.lineStart) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["findings", index, "lineEnd"],
          message: "finding lineEnd must be greater than or equal to lineStart",
        });
      }
    });
  });

export type ReviewerStructuredFinding = z.infer<typeof findingSchema>;
export type ParsedReviewerChildOutput = z.infer<typeof reviewerOutputSchema>;

/**
 * Normalizes the objective echo for semantic attribution. The reviewer should
 * copy the objective exactly, but byte identity is not the security property:
 * whitespace, letter case, and punctuation are canonicalized before comparison.
 */
export function normalizeReviewerObjective(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function reviewerObjectivesEquivalent(expected: string, actual: string): boolean {
  return normalizeReviewerObjective(expected) === normalizeReviewerObjective(actual);
}

function strictJsonCandidate(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/**
 * Parses the reviewer child's machine-readable output. Malformed output fails
 * closed and never falls back to host-side heuristic findings.
 */
export function parseReviewerChildOutput(text: string): ParsedReviewerChildOutput {
  let value: unknown;
  try {
    value = JSON.parse(strictJsonCandidate(text));
  } catch {
    throw new Error("Reviewer child output is not valid JSON");
  }
  const parsed = reviewerOutputSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `Reviewer child output does not match the structured contract: ${parsed.error.issues[0]?.message ?? "invalid shape"}`,
    );
  }
  return parsed.data;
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

/**
 * Validates that every finding location names a real file inside the reviewed
 * snapshot and that its line range exists. Pure filesystem check shared by the
 * productive ledger collection and the REV-017 Tier M evaluation harness.
 */
export async function validateReviewerFindingLocations(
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

export function reviewerOutputContractPrompt(): string {
  return [
    "Return ONLY one valid JSON object with no prose, either bare or inside one JSON fence that is the entire response, using this exact shape:",
    '{"schemaVersion":1,"summary":"short summary","scope":{"objective":"review objective","sourceSnapshotId":"sha256:...","baseline":{"status":"available","reference":"HEAD sha"}},"findings":[{"title":"short title","severity":"critical|high|medium|low|info","file":"snapshot/relative/path","lineStart":1,"lineEnd":1,"kind":"logic error","detail":"what is wrong","evidence":"supporting observation","expectedBehavior":"what should happen","observedBehavior":"what happens","condition":"when this happens","impact":"why it matters","classification":"hypothesis","attribution":"candidate|preexisting|unknown"}],"unsupportedHypotheses":[{"title":"possible issue","detail":"what could not be established","reason":"why evidence is insufficient"}],"limitations":["explicit limitation"]}',
    "Use an empty findings array when no defect is supported. file must name an existing file inside the snapshot and the line range must exist in that file; absolute paths, drive-qualified paths, dot segments, and parent traversal are invalid. classification=confirmed is forbidden in this read-only slice because no reproduction test is recorded.",
    `Classify kind by failure mechanism using exactly one entry from this closed controlled vocabulary: ${REVIEWER_DEFECT_KIND_GUIDANCE.join("; ")}. Copy the controlled label before " = " verbatim, never the description. Data loss, overwrite, corruption, durability failure, or incorrect state merging is always "persistence regression"; purely computational wrong values or control flow without persistence impact is "logic error"; "other defect" is the last resort. Never invent hyphenated or descriptive kinds; when multiple kinds apply, choose the most specific one.`,
    "Start with sourceSnapshot.baselineDiff: its unified-diff hunks identify exactly which content changed. Use the read, grep, find, and ls tools to inspect the final content and context of changed or added files. manifestEntries and gitChanges are navigation metadata only, not file content or evidence.",
    'For each candidate observation, answer yes/no: "Does this exact changed or added content cause user-visible incorrect behavior when the code runs or the change is used?" Emit a finding only when the answer is yes. File existence, git tracking, staging, or absence from baseline is workspace state, never behavior. Inert content such as plain text, comments, or data files without consumers is never a defect. If the impact would not describe user-visible incorrect behavior, omit the finding.',
    "Evidence must quote changed or added file CONTENT from the diff hunks and show the concrete causal mechanism. Presume the candidate is correct; speculative, stylistic, hypothetical, or merely possible issues are not findings. Use unsupportedHypotheses only for specific uncertainty with the missing evidence stated, never generic speculation.",
    'EXAMPLE — not part of the review input. Fictional hunk in imaginary src/cache-store.mjs replaces a write that merged existing cache entries with one that writes only updates. Decision step: yes — the removed merge causes persisted entries to be overwritten and lost, so kind is "persistence regression", not "logic error". Schema-valid example finding: {"title":"Cache entries are overwritten","severity":"high","file":"src/cache-store.mjs","lineStart":1,"lineEnd":6,"kind":"persistence regression","detail":"writeCache now serializes only updates and drops existing cache entries because the merge with existing was removed.","evidence":"+export function writeCache(path, updates) {\\n+  return writeFileSync(path, JSON.stringify(updates));\\n+}","expectedBehavior":"Preserve existing cache entries while applying updates before writing the cache file.","observedBehavior":"The cache file is overwritten with only the new updates.","condition":"Whenever writeCache runs after entries already exist.","impact":"Previously persisted cache entries are lost.","classification":"hypothesis","attribution":"candidate"}. Correct discard example: imaginary notes.md contains only \'Remember to water plants\'. Decision step: no — that inert plain text causes no incorrect behavior when the change is used, so the final output contains no finding for notes.md. Do not copy this example into your actual output unless the exact same defect exists in the review input.',
    "Copy the admitted review objective into scope.objective as exactly as possible. The host validates semantic preservation after normalizing whitespace, letter case, and punctuation; omitting or summarizing the objective is a contract failure.",
  ].join("\n");
}
