export type CommitDecorations = {
  isHead: boolean;
  branch: string | undefined;
  hasRemote: boolean;
  tags: string[];
};

/** Parse git `%D` decoration names into the dense commit-row tip model. */
export function commitDecorations(refs: string[]): CommitDecorations {
  let isHead = false;
  let branch: string | undefined;
  const tags: string[] = [];
  const other: string[] = [];
  for (const raw of refs) {
    const ref = raw.trim();
    if (!ref) continue;
    if (ref === "HEAD") {
      isHead = true;
      continue;
    }
    if (ref.startsWith("HEAD -> ")) {
      isHead = true;
      branch = ref.slice("HEAD -> ".length);
      continue;
    }
    if (ref.startsWith("tag: ")) {
      tags.push(ref.slice("tag: ".length));
      continue;
    }
    other.push(ref);
  }
  if (!branch) {
    branch = other.find((ref) => !ref.includes("/")) ?? other[0];
  }
  const hasRemote =
    other.some((ref) => ref === "origin/HEAD") ||
    (branch != null && other.some((ref) => ref !== branch && ref.endsWith(`/${branch}`)));
  return { isHead, branch, hasRemote, tags };
}
