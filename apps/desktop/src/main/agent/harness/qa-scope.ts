/** Pure QA evidence path normalization and changed-path coverage. */

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\\/g, "/").replace(/^\.\//, "");
}

export function safePath(path: string): string | undefined {
  const cleaned = path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned.length > 240 || cleaned.includes("\0")) return undefined;
  return cleaned;
}

export function evidencePaths(eventPaths: string[] | undefined): string[] | undefined {
  if (!eventPaths) return undefined;
  return [
    ...new Set(eventPaths.map(safePath).filter((path): path is string => path !== undefined)),
  ].slice(0, 20);
}

export function coversChangedPaths(
  eventPaths: string[] | undefined,
  changedPaths: string[],
  fullProject: boolean | undefined,
): boolean {
  if (changedPaths.length === 0) return true;
  if (!eventPaths) return fullProject === true;
  const checked = new Set(eventPaths.map(normalized));
  return changedPaths.every((path) => {
    const changed = normalized(path);
    return [...checked].some((scope) => changed === scope || changed.startsWith(`${scope}/`));
  });
}
