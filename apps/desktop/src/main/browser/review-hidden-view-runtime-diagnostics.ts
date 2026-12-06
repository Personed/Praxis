import { mkdir, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { exportKiriRuntimeDiagnostics, type KiriRuntimeOperation } from "../kiri/runtime-reverse";
import { infrastructureInconclusive } from "./review-hidden-control-error";

type ExportOperation = typeof exportKiriRuntimeDiagnostics;

async function writeAtomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${process.pid}-${Date.now()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

async function containedExistingFile(root: string, path: string): Promise<string> {
  const [realRoot, realPath] = await Promise.all([realpath(root), realpath(path)]);
  const rel = relative(realRoot, realPath);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error("runtime diagnostics export escapes the probe artifact root");
  }
  return rel.split(sep).join("/");
}

/** Exports diagnostics for the factual RuntimeManager operations used by the
 * probe. The operations must come from real leases observed during execution;
 * an empty or synthetic operation list is never converted into proof. */
export async function exportHiddenViewRuntimeDiagnostics(input: {
  artifactRoot: string;
  operations: readonly KiriRuntimeOperation[];
  exportOperation?: ExportOperation;
}): Promise<string> {
  if (input.operations.length === 0) {
    throw infrastructureInconclusive("no factual RuntimeManager operation was observed");
  }
  const root = resolve(input.artifactRoot);
  const directory = join(root, "supporting", "runtime-diagnostics");
  await mkdir(directory, { recursive: true });
  const exporter = input.exportOperation ?? exportKiriRuntimeDiagnostics;
  const seen = new Set<string>();
  const operations = [];
  try {
    for (const operation of input.operations) {
      if (seen.has(operation.operationId)) continue;
      seen.add(operation.operationId);
      const exported = await exporter(operation.operationId, directory);
      const path = await containedExistingFile(root, resolve(exported.path));
      operations.push({
        operationId: operation.operationId,
        consumerId: operation.consumerId,
        installationId: operation.installationId,
        compatibleProfileKey: operation.compatibleProfileKey,
        platform: operation.platform,
        artifactDigest: operation.artifactDigest,
        path,
        externalSharing: exported.externalSharing,
      });
    }
    const indexPath = join(directory, "index.json");
    await writeAtomicJson(indexPath, {
      schemaVersion: 1,
      kind: "rev003-hidden-view-runtime-diagnostics-index",
      automaticExternalLogSharing: false,
      operations,
    });
    return relative(root, indexPath).split(sep).join("/");
  } catch (error) {
    if (error instanceof Error && error.name === "ReviewHiddenControlError") throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(`runtime diagnostics export failed: ${detail}`);
  }
}
