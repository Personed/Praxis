/** Pure PlanBuild finalization decisions shared with the Rust runtime foundation. */

import type { AutoQAStatus } from "./harness/qa-evidence";
import { normalizeWorkspacePathForPlatform } from "./runtime-session-support";

export type PlanBuildCompletionStatus = "built" | "not_built";

/**
 * A build plan is built only when the completed run produced a current,
 * untruncated workspace diff with at least one changed file attributable to a
 * source write recorded for that run. Paths are normalized before comparison.
 */
export function planBuildCompletionStatus(input: {
  hasChanges: boolean;
  truncated: boolean | undefined;
  fileCount: number | undefined;
  sourceWritePaths: readonly string[];
  changedPaths: readonly string[];
  platform: NodeJS.Platform;
}): PlanBuildCompletionStatus {
  if (
    !input.hasChanges ||
    input.truncated ||
    !(input.fileCount !== undefined && input.fileCount > 0)
  )
    return "not_built";
  const sourceWritePaths = new Set(
    input.sourceWritePaths.map((path) => normalizeWorkspacePathForPlatform(path, input.platform)),
  );
  const changedPaths = new Set(
    input.changedPaths.map((path) => normalizeWorkspacePathForPlatform(path, input.platform)),
  );
  return [...sourceWritePaths].some((path) => changedPaths.has(path)) ? "built" : "not_built";
}

/**
 * Whether the latest QA result is acceptable proof for marking a plan built.
 * `user_confirmed` is deliberately insufficient: it means automated evidence
 * was not verified. Optional QA may be absent only as an explicit not_required result.
 */
export function planBuildQaAcceptsBuilt(
  qa: { required: boolean; status: AutoQAStatus } | undefined,
): boolean {
  if (!qa) return false;
  return qa.required
    ? qa.status === "passed"
    : qa.status === "passed" || qa.status === "not_required";
}
