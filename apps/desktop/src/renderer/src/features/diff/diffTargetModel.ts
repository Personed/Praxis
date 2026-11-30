import type { DiffTarget } from "../../../../shared/contracts";
import type { ChangeScope } from "./changeScopes";

/** Resolve the authoritative comparison selected by the Git review panel. */
export function targetForScope(
  scope: ChangeScope,
  sessionId: string | undefined,
  commit: string | undefined,
  base: string | undefined,
): DiffTarget | undefined {
  if (scope === "unstaged" || scope === "staged") return { type: scope };
  if (scope === "commit") return commit ? { type: "commit", commit } : undefined;
  if (scope === "branch") return { type: "branch", ...(base ? { base } : {}) };
  if (scope === "last-turn") return sessionId ? { type: "last-turn", sessionId } : undefined;
  return undefined;
}

/** Case/separator-normalized workspace path used only for identity comparisons. */
export function normalizeDiffPath(path: string | undefined): string {
  return (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
