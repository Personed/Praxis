import { captureCheckoutTree, getHeadCommit } from "../../git/git-service";

export type ProjectModelRevision = {
  /** Current Git commit, retained for commit-aware consumers. */
  head: string;
  /** Git tree hash of the live checkout; changes on edits, checkout, or branch switches. */
  revision: string;
};

/** Coherent Project Model revision for the live workspace, not merely immutable HEAD. */
export async function resolveProjectModelRevision(
  cwd: string,
): Promise<ProjectModelRevision | undefined> {
  const [head, revision] = await Promise.all([
    getHeadCommit(cwd),
    captureCheckoutTree(cwd, { excludePathspecs: [":(exclude).codegraph/**"] }),
  ]);
  if (!head || !revision) return undefined;
  return { head, revision };
}
