// Corrective retry suffix shared by the productive reviewer child and the REV
// Tier M lanes. The strict contract requires the literal
// classification=hypothesis on every finding; small local models need this
// repeated explicitly after an invalid first response.

export const REVIEWER_CONTRACT_RETRY_SUFFIX = [
  "IMPORTANT: your response must be exactly one JSON object matching the required reviewer output schema — no prose, no markdown fences, no commentary.",
  'Every finding object MUST include "classification":"hypothesis" exactly; never omit the field and never use any other classification value.',
  "Copy the admitted review objective into scope.objective as exactly as possible; do not omit, truncate, or summarize it.",
  'Every finding kind MUST use the closed controlled vocabulary exactly. Copy only the controlled label before " = " verbatim; never copy the description after " = ". For data loss, overwrite, corruption, durability, or state-merge mistakes use exactly "persistence regression" — "state-merge mistakes" is invalid. Presume the candidate correct unless concrete snapshot evidence proves actual incorrect behavior.',
  "Version-control status alone is never a finding: untracked, staged, committed, or dirty state is review input, and workspace-hygiene observations or speculative impacts without causal evidence must not become findings.",
].join("\n");

export function reviewerContractRetrySuffixForInvalidation(invalidationReason?: string): string {
  if (!invalidationReason?.includes("does not preserve the reviewed source baseline")) {
    return REVIEWER_CONTRACT_RETRY_SUFFIX;
  }
  return `${REVIEWER_CONTRACT_RETRY_SUFFIX}\nYour previous response did not preserve scope.baseline. Copy scope.baseline exactly from sourceSnapshot.baseline in the input review context bundle, preserving every field and value; do not use schema examples or placeholders.`;
}
