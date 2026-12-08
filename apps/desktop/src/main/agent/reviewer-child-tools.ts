import { constants } from "node:fs";
import {
  access as fsAccess,
  readdir as fsReaddir,
  readFile as fsReadFile,
  realpath as fsRealpath,
  stat as fsStat,
} from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { glob as globFiles } from "tinyglobby";

export const REVIEWER_CHILD_TOOL_NAMES = ["read", "grep", "find", "ls"] as const;

function lexicalContains(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function assertSnapshotPath(root: string, candidate: string): Promise<string> {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  if (!lexicalContains(resolvedRoot, resolvedCandidate)) {
    throw new Error("Reviewer tool access is confined to the canonical source snapshot");
  }
  const [realRoot, realCandidate] = await Promise.all([
    fsRealpath(resolvedRoot),
    fsRealpath(resolvedCandidate).catch(() => undefined),
  ]);
  if (realCandidate && !lexicalContains(realRoot, realCandidate)) {
    throw new Error("Reviewer tool access cannot follow a path outside the canonical snapshot");
  }
  return resolvedCandidate;
}

async function confinedPath(root: string, path: string): Promise<string> {
  return assertSnapshotPath(root, path);
}

async function confinedExists(root: string, path: string): Promise<boolean> {
  try {
    await fsAccess(await confinedPath(root, path));
    return true;
  } catch {
    return false;
  }
}

/** Builds read-only Pi tools whose filesystem operations fail outside the frozen snapshot. */
export function createReviewerSnapshotToolDefinitions(snapshotRoot: string): ToolDefinition[] {
  const root = resolve(snapshotRoot);
  const tools = [
    createReadToolDefinition(root, {
      operations: {
        access: async (path) => fsAccess(await confinedPath(root, path), constants.R_OK),
        readFile: async (path) => fsReadFile(await confinedPath(root, path)),
      },
    }),
    createGrepToolDefinition(root, {
      operations: {
        isDirectory: async (path) => (await fsStat(await confinedPath(root, path))).isDirectory(),
        readFile: async (path) => fsReadFile(await confinedPath(root, path), "utf8"),
      },
    }),
    createFindToolDefinition(root, {
      operations: {
        exists: (path) => confinedExists(root, path),
        glob: async (pattern, cwd, options) => {
          const searchRoot = await confinedPath(root, cwd);
          const matches = await globFiles(pattern, {
            cwd: searchRoot,
            absolute: true,
            dot: true,
            followSymbolicLinks: false,
            ignore: options.ignore,
            onlyFiles: true,
          });
          return matches
            .map((match) => resolve(match))
            .filter((match) => lexicalContains(root, match))
            .slice(0, options.limit);
        },
      },
    }),
    createLsToolDefinition(root, {
      operations: {
        exists: (path) => confinedExists(root, path),
        stat: async (path) => fsStat(await confinedPath(root, path)),
        readdir: async (path) => fsReaddir(await confinedPath(root, path)),
      },
    }),
  ];
  return tools as ToolDefinition[];
}
