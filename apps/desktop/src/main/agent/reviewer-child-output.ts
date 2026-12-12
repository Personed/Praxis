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
    'The schema shape above uses illustrative placeholder values. In particular, "HEAD sha" is not a value to copy: scope.baseline must be copied exactly from sourceSnapshot.baseline in the input review context bundle, preserving every field and value. If the input baseline is available, scope.baseline.reference must be the exact reference string from that input object, never a placeholder or paraphrase.',
    "Use an empty findings array when no defect is supported. file must name an existing file inside the snapshot and the line range must exist in that file; absolute paths, drive-qualified paths, dot segments, and parent traversal are invalid. classification=confirmed is forbidden in this read-only slice because no reproduction test is recorded.",
    `Classify every finding kind as exactly one entry from this closed controlled vocabulary, choosing the most specific category: ${REVIEWER_DEFECT_KIND_GUIDANCE.join("; ")}. The kind value must be copied verbatim from the controlled label before " = "; never copy or adapt the description after " = ". Concrete example: evidence about data loss, overwrite, corruption, durability, or state-merge mistakes must use kind "persistence regression"; kind "state-merge mistakes" is always invalid because it is a description, not a controlled label. Never invent hyphenated or descriptive kinds.`,
    'Choose kind by the failure mechanism: if the defect causes data loss, overwrite, corruption, durability failure, or incorrect state merging — even when caused by wrong logic — kind MUST be "persistence regression". "logic error" is only for defects whose consequences are purely computational (wrong values, wrong control flow) with no persistence/state-durability impact. "other defect" is the last resort, never a default. When multiple kinds apply, choose the most specific one.',
    "Use the exact base-form verbs and operation names that appear in the code or describe the operation itself. Do not replace an operation name with a paraphrase or inflected form when explaining the mechanism. For example, if a change removes a cache eviction step, detail must say evict rather than evicting or evicted; if a change bypasses an input validation operation, detail must say validate rather than validation skip. Precise mechanism names are required in detail/evidence.",
    "Presume the candidate is correct unless a defect is concretely supported. Never report speculative, stylistic, hypothetical, or merely possible issues as findings. Every finding requires evidence that cites concrete snapshot content plus a causal explanation of actual incorrect behavior; if that support is absent, omit the finding. Do not use unsupportedHypotheses to retain generic speculation when the candidate appears correct.",
    "Version-control state is review input, never a defect by itself. Workspace files are inputs under review. Every finding must quote changed or added file CONTENT (code or text lines from the diff hunks) as evidence. Manifest metadata, git status, and file existence are never evidence of a defect.",
    "Review the diff hunks: analyze what the changed/added content DOES. New files present in the workspace are part of the change; report defects in their content, never their existence. manifestEntries and gitChanges are metadata that tell you where to inspect; they are not file content.",
    "A finding requires the quoted content itself to CAUSE incorrect behavior when the code runs or the change is used. Quoting content is necessary but not sufficient: harmless or inert content (plain text, comments, data files without consumers) is not a defect. New files are part of the change under review; their content must actually do something wrong for a finding to exist. The absence of a file from git tracking, staging, or the baseline is workspace state, never behavior.",
    "Start with sourceSnapshot.baselineDiff: its unified-diff hunks identify exactly which content changed from the baseline. Then use the read, grep, find, and ls tools to inspect the final content and surrounding context of the changed or added files identified by those hunks and by gitChanges/manifestEntries. Each finding must point to concrete changed or added content lines, or to a concrete behavioral omission caused by those changed lines, never to a manifest entry itself. Even classification=hypothesis findings require a concrete causal mechanism linking code or behavior in the candidate change to actual incorrect behavior. Speculative impacts such as 'may contain sensitive data' are not findings unless the snapshot content itself provides that evidence; use unsupportedHypotheses only for specific uncertainty with the missing evidence stated.",
    'EXAMPLE — not part of the review input. Fictional changed hunk for imaginary file src/cache-store.mjs: \'-export function writeCache(path, existing, updates) { return writeFileSync(path, JSON.stringify({ ...existing, ...updates })); }\' is replaced by \'+export function writeCache(path, updates) { return writeFileSync(path, JSON.stringify(updates)); }\'. Process: the removed merge is the failure mechanism; existing cache entries are overwritten and lost when the function runs; because the concrete consequence is persisted-data loss, kind MUST be "persistence regression", not "logic error". Schema-valid example finding: {"title":"Cache entries are overwritten","severity":"high","file":"src/cache-store.mjs","lineStart":1,"lineEnd":6,"kind":"persistence regression","detail":"writeCache now serializes only updates and drops existing cache entries because the merge with existing was removed.","evidence":"+export function writeCache(path, updates) {\\n+  return writeFileSync(path, JSON.stringify(updates));\\n+}","expectedBehavior":"Preserve existing cache entries while applying updates before writing the cache file.","observedBehavior":"The cache file is overwritten with only the new updates.","condition":"Whenever writeCache runs after entries already exist.","impact":"Previously persisted cache entries are lost.","classification":"hypothesis","attribution":"candidate"}. Correct discard example: an imaginary notes.md containing only \'Remember to water plants\' is inert plain text with no consumer; although quotable, it causes no incorrect behavior when the change is used, so the correct output reports no finding for notes.md. Do not copy this example into your actual output unless the exact same defect exists in the review input.',
    "Copy the admitted review objective into scope.objective as exactly as possible. The host validates semantic preservation after normalizing whitespace, letter case, and punctuation; omitting or summarizing the objective is a contract failure.",
  ].join("\n");
}
