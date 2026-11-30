import { posix, win32 } from "node:path";
import type { ContextItem } from "../../shared/contracts";

const MAX_PROJECT_MEMORY_CONTEXT_HINTS = 32;

type PathPlatform = "posix" | "win32";

function pathApi(platform: PathPlatform) {
  return platform === "win32" ? win32 : posix;
}

/** Pure Project Memory context hint extraction, parameterized for exact host path semantics. */
export function projectMemoryHintsForPlatform(
  items: ContextItem[] | undefined,
  cwd: string,
  platform: PathPlatform,
  processCwd: string,
): { paths: string[]; symbols: string[] } {
  const path = pathApi(platform);
  const paths = new Set<string>();
  const symbols = new Set<string>();
  const addPath = (candidate: string | undefined): void => {
    if (!candidate || paths.size >= MAX_PROJECT_MEMORY_CONTEXT_HINTS) return;
    const absolute =
      path.isAbsolute(candidate) || win32.isAbsolute(candidate)
        ? path.resolve(processCwd, candidate)
        : path.resolve(cwd, candidate);
    const relativePath = path.relative(cwd, absolute);
    if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${path.sep}`)) return;
    paths.add(relativePath.split(path.sep).join("/"));
  };
  for (const item of items ?? []) {
    if (item.type === "file" || item.type === "folder" || item.type === "excerpt") {
      addPath(item.path);
    } else if (item.type === "design-element") {
      addPath(item.element.source?.file);
      if (item.element.componentName && symbols.size < MAX_PROJECT_MEMORY_CONTEXT_HINTS) {
        symbols.add(item.element.componentName);
      }
    }
  }
  return { paths: [...paths], symbols: [...symbols] };
}

/** Project Memory hints using the current host's `node:path` semantics. */
export function projectMemoryHints(
  items: ContextItem[] | undefined,
  cwd: string,
): { paths: string[]; symbols: string[] } {
  return projectMemoryHintsForPlatform(
    items,
    cwd,
    process.platform === "win32" ? "win32" : "posix",
    process.cwd(),
  );
}
