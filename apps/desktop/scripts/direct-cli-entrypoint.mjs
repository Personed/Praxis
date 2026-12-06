import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True only when this module's own file is the real Node entrypoint. Bundlers
 * give every module the bundle's import.meta.url, so import.meta alone cannot
 * distinguish a direct script invocation from code bundled into the sidecar.
 */
export function isDirectCliEntrypoint(importMetaUrl, scriptName) {
  const entrypoint = process.argv[1];
  if (!entrypoint || basename(entrypoint) !== scriptName) return false;
  try {
    return fileURLToPath(importMetaUrl) === realpathSync(entrypoint);
  } catch {
    return false;
  }
}
