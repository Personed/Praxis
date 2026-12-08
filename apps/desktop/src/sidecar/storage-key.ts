/**
 * Custody of the AES key backing the sidecar's safeStorage implementation.
 *
 * The key used to live in `userData/.storage-key` as plaintext hex — ciphertexts
 * and their key sat in the same directory, so exfiltrating userData exposed
 * every stored secret. The key now lives in the OS keychain (service `modus`,
 * account `storage-key`) reached through the Tauri host's reverse-RPC bridge;
 * the exact same key bytes are migrated, never rotated, so existing
 * ciphertexts stay decryptable.
 *
 * Fail-closed rules: no new plaintext key file is ever written; a plaintext
 * remnant is deleted only after the keychain copy is re-read and byte-compared
 * and a probe round-trip succeeds; keychain unavailability or ambiguity
 * (keychain and plaintext disagree) is an explicit error, never a silent
 * fallback.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isKeychainUnavailableError, KeychainUnavailableError } from "../shared/keychain-error";
import { ReverseRpcClient } from "./reverse-rpc";

export const STORAGE_KEY_FILE_NAME = ".storage-key";
const KEY_HEX_LENGTH = 64;

/** Minimal backend seam — the unit of mockability for CI/headless tests. */
export interface StorageKeychainBackend {
  /** Hex key, or undefined when no entry exists. Throws when unavailable. */
  get(): Promise<string | undefined>;
  set(value: string): Promise<void>;
  /**
   * Volatile backends (in-memory dev/test seams) lose their content when the
   * process exits. They must never run destructive plaintext migration:
   * deleting the on-disk key after copying it into volatile memory would
   * render every existing ciphertext undecryptable on the next start.
   */
  readonly volatile?: boolean;
}

export function createReverseKeychainBackend(endpoint: {
  port: number;
  token: string;
}): StorageKeychainBackend {
  const client = new ReverseRpcClient(endpoint);
  return {
    async get() {
      try {
        const value = await client.invoke<string>("keychain.get", null);
        return typeof value === "string" ? value : undefined;
      } catch (error) {
        if ((error as Error).name === "NoEntry") {
          return undefined;
        }
        throw error;
      }
    },
    async set(value) {
      await client.invoke("keychain.set", { value });
    },
  };
}

/** In-memory seam for unit tests and headless development — never production. */
export function createInMemoryKeychainBackend(
  initial?: string,
  options?: { volatile?: boolean },
): StorageKeychainBackend {
  let value = initial;
  return {
    volatile: options?.volatile !== false,
    async get() {
      return value;
    },
    async set(next) {
      value = next;
    },
  };
}

export type KeychainAvailability =
  | { available: true; state: "available-empty" | "available-configured" }
  | { available: false; state: "unavailable" };

/**
 * Non-destructive availability probe. `get` is deliberately the probe: it
 * proves the Secret Service path answers without creating, rotating or
 * deleting key material. `NoEntry` is normalized to `undefined` by production
 * backends and therefore means available-but-empty.
 */
export async function probeKeychainAvailability(
  backend: StorageKeychainBackend | undefined,
): Promise<KeychainAvailability> {
  if (!backend) return { available: false, state: "unavailable" };
  try {
    const value = await backend.get();
    return {
      available: true,
      state: value === undefined ? "available-empty" : "available-configured",
    };
  } catch {
    return { available: false, state: "unavailable" };
  }
}

function asKeychainUnavailable(error: unknown): never {
  if (isKeychainUnavailableError(error)) throw error;
  throw new KeychainUnavailableError(undefined, { cause: error });
}

function isValidKeyHex(hex: string): boolean {
  return /^[0-9a-f]+$/i.test(hex) && hex.length === KEY_HEX_LENGTH;
}

async function readPlaintextKey(keyFilePath: string): Promise<string | undefined> {
  try {
    const contents = (await readFile(keyFilePath, "utf8")).trim();
    return isValidKeyHex(contents) ? contents : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function writeKeychainVerified(backend: StorageKeychainBackend, hex: string): Promise<void> {
  try {
    await backend.set(hex);
  } catch (error) {
    asKeychainUnavailable(error);
  }
  let reread: string | undefined;
  try {
    reread = await backend.get();
  } catch (error) {
    asKeychainUnavailable(error);
  }
  if (reread !== hex) {
    throw new Error("The OS keychain storage-key write could not be verified byte-for-byte.");
  }
}

/**
 * Probe the key material with a full encrypt/decrypt round-trip before any
 * plaintext remnant is deleted: proves the migrated bytes actually drive the
 * AES-GCM pipeline used for real ciphertexts.
 */
function probeRoundTrip(hex: string, derive: (hex: string) => Buffer): void {
  const key = derive(hex);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update("modus-storage-key-probe", "utf8"),
    cipher.final(),
  ]);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(cipher.getAuthTag());
  const roundTrip = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  if (roundTrip !== "modus-storage-key-probe") {
    throw new Error("The storage key failed the encrypt/decrypt probe round-trip.");
  }
}

/**
 * Resolve the storage key hex, migrating a plaintext remnant into the keychain
 * when needed. `derive` turns the hex into the AES key exactly as the shim's
 * cipher does, so the probe exercises the real production derivation.
 *
 * Order is load-bearing: write keychain → re-read → byte-compare → probe
 * round-trip → only then delete plaintext. A crash anywhere before the delete
 * leaves both copies consistent, so re-running is idempotent.
 */
export async function resolveStorageKeyHex(input: {
  userDataPath: string;
  backend: StorageKeychainBackend;
  derive: (hex: string) => Buffer;
}): Promise<string> {
  const keyFilePath = join(input.userDataPath, STORAGE_KEY_FILE_NAME);
  let keychainHex: string | undefined;
  try {
    keychainHex = await input.backend.get();
  } catch (error) {
    asKeychainUnavailable(error);
  }
  const plaintextHex = await readPlaintextKey(keyFilePath);

  if (input.backend.volatile === true && plaintextHex !== undefined) {
    throw new Error(
      "A legacy plaintext storage key exists but the configured keychain backend is volatile; refusing destructive migration that would orphan existing secrets.",
    );
  }

  if (keychainHex !== undefined) {
    if (!isValidKeyHex(keychainHex)) {
      throw new Error("The OS keychain storage-key entry is corrupt.");
    }
    if (plaintextHex !== undefined && plaintextHex !== keychainHex) {
      throw new Error(
        "The OS keychain storage-key and the legacy plaintext key disagree; refusing to guess which one protects existing secrets.",
      );
    }
    if (plaintextHex !== undefined) {
      // Interrupted migration finishing its last step: the copies agree and
      // the keychain is already authoritative, so the plaintext can go.
      await rm(keyFilePath, { force: true });
    }
    return keychainHex;
  }

  if (plaintextHex !== undefined) {
    await writeKeychainVerified(input.backend, plaintextHex);
    probeRoundTrip(plaintextHex, input.derive);
    await rm(keyFilePath, { force: true });
    return plaintextHex;
  }

  // Fresh install: generate into the keychain directly, plaintext never
  // touches disk.
  const generated = randomBytes(32).toString("hex");
  await writeKeychainVerified(input.backend, generated);
  return generated;
}

/** Test hook for the legacy plaintext path — production never writes it. */
export async function writePlaintextKeyForTest(userDataPath: string, hex: string): Promise<void> {
  await writeFile(join(userDataPath, STORAGE_KEY_FILE_NAME), hex, { mode: 0o600 });
}
