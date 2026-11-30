/** Small pure session/workspace support helpers shared with the Rust runtime foundation. */

/** Normalizes workspace paths before comparing changed files, preserving platform casing. */
export function normalizeWorkspacePathForPlatform(path: string, platform: NodeJS.Platform): string {
  const normalized = path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function normalizeWorkspacePath(path: string): string {
  return normalizeWorkspacePathForPlatform(path, process.platform);
}

/** Applies the optional high-thinking budget with exact delete-vs-replace semantics. */
export function setSessionThinkingBudget(
  session: { agent: { thinkingBudgets?: { high?: number } } },
  budget: number | undefined,
): void {
  if (budget === undefined) {
    delete session.agent.thinkingBudgets;
  } else {
    session.agent.thinkingBudgets = { high: budget };
  }
}
