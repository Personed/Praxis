import { constants } from "node:fs";
import { link, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CHECKPOINT_BYTES = 1024 * 1024;

export type ReviewArtifactSource = (
  offset: number,
  signal?: AbortSignal,
) => AsyncIterable<Uint8Array>;

export class ReviewArtifactIntegrityError extends Error {}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code;
}

async function readCheckpoint(
  directory: string,
  offset: number,
  length: number,
): Promise<Buffer | null> {
  const path = join(directory, String(offset));
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  });
  if (!file) return null;
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(length) || (await realpath(path)) !== path) {
      throw new Error("Review artifact checkpoint is not a regular file with the expected size");
    }
    const content = Buffer.allocUnsafe(length);
    let position = 0;
    while (position < length) {
      const { bytesRead } = await file.read(content, position, length - position, position);
      if (bytesRead === 0) throw new Error("Review artifact checkpoint ended early");
      position += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (after.size !== before.size || after.ctimeNs !== before.ctimeNs) {
      throw new Error("Review artifact checkpoint changed while reading");
    }
    return content;
  } finally {
    await file.close();
  }
}

async function persistCheckpoint(
  directory: string,
  offset: number,
  content: Buffer,
): Promise<void> {
  if ((await realpath(directory)) !== directory) {
    throw new Error("Review artifact checkpoint directory changed during import");
  }
  const staging = await mkdtemp(join(directory, "chunk-"));
  try {
    const path = join(staging, "content");
    await writeFile(path, content, { flag: "wx", mode: 0o400, flush: true });
    try {
      await link(path, join(directory, String(offset)));
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      const existing = await readCheckpoint(directory, offset, content.length);
      if (!existing?.equals(content)) throw new Error("Conflicting review artifact checkpoint");
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Recover a durable prefix and request the remainder from a seekable export. */
export async function* readCheckpointedReviewArtifact(
  directory: string,
  sizeBytes: number,
  source: ReviewArtifactSource,
  signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  let offset = 0;
  while (offset < sizeBytes) {
    signal?.throwIfAborted();
    const length = Math.min(CHECKPOINT_BYTES, sizeBytes - offset);
    const checkpoint = await readCheckpoint(directory, offset, length);
    if (!checkpoint) break;
    offset += checkpoint.length;
    yield checkpoint;
  }
  if (offset === sizeBytes && sizeBytes > 0) return;

  let buffer = Buffer.allocUnsafe(Math.min(CHECKPOINT_BYTES, sizeBytes - offset));
  let filled = 0;
  for await (const received of source(offset, signal)) {
    signal?.throwIfAborted();
    if (received.length > sizeBytes - offset - filled) {
      throw new ReviewArtifactIntegrityError("Review artifact stream exceeded its expected size");
    }
    let consumed = 0;
    while (consumed < received.length) {
      const length = Math.min(buffer.length - filled, received.length - consumed);
      buffer.set(received.subarray(consumed, consumed + length), filled);
      filled += length;
      consumed += length;
      if (filled === buffer.length && offset + filled < sizeBytes) {
        await persistCheckpoint(directory, offset, buffer);
        yield buffer;
        offset += filled;
        buffer = Buffer.allocUnsafe(Math.min(CHECKPOINT_BYTES, sizeBytes - offset));
        filled = 0;
      }
    }
  }
  if (offset + filled !== sizeBytes) {
    throw new Error("Review artifact stream ended before its expected size");
  }
  // A final checkpoint addresses an export that reached EOF at its exact expected length.
  if (filled > 0) {
    await persistCheckpoint(directory, offset, buffer);
    yield buffer;
  }
}
