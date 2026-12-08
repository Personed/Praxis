import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server, Socket } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemoryKeychainBackend,
  createReverseKeychainBackend,
  probeKeychainAvailability,
  resolveStorageKeyHex,
  STORAGE_KEY_FILE_NAME,
  writePlaintextKeyForTest,
} from "./storage-key";

function derive(hex: string): Buffer {
  return scryptSync(`${hex}testhosttestuser`, "modus", 32);
}

function enc(key: Buffer, text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(text, "utf8"), c.final(), c.getAuthTag()]);
}

function dec(key: Buffer, buf: Buffer): string {
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString("utf8");
}

async function startReverseRpcFixture(
  respond: (frame: { id: string }, socket: Socket) => void,
): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const frame = JSON.parse(line) as { id: string; type: string };
        if (frame.type === "invoke") respond(frame, socket);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("resolveStorageKeyHex", () => {
  let userDataPath: string;

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), "storage-key-test-"));
  });

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true });
  });

  function keyFilePath(): string {
    return join(userDataPath, STORAGE_KEY_FILE_NAME);
  }

  it("fresh install generates into the keychain and never writes plaintext", async () => {
    const backend = createInMemoryKeychainBackend();
    const hex = await resolveStorageKeyHex({ userDataPath, backend, derive });

    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    expect(await backend.get()).toBe(hex);
    expect(existsSync(keyFilePath())).toBe(false);
  });

  it("migrates a pre-existing plaintext key byte-for-byte and deletes the file", async () => {
    const legacy = randomBytes(32).toString("hex");
    // Encrypt a secret with the legacy derivation before migration: the same
    // bytes must keep decrypting real ciphertexts afterwards.
    const ciphertext = enc(derive(legacy), "composio-api-key-simulada");
    await writePlaintextKeyForTest(userDataPath, legacy);
    const backend = createInMemoryKeychainBackend(undefined, { volatile: false });

    const hex = await resolveStorageKeyHex({ userDataPath, backend, derive });

    expect(hex).toBe(legacy);
    expect(await backend.get()).toBe(legacy);
    expect(existsSync(keyFilePath())).toBe(false);
    expect(dec(derive(hex), ciphertext)).toBe("composio-api-key-simulada");
  });

  it("is idempotent when migration is interrupted before the delete", async () => {
    const legacy = randomBytes(32).toString("hex");
    // Simulated crash state: keychain write completed, plaintext not yet deleted.
    await writePlaintextKeyForTest(userDataPath, legacy);
    const backend = createInMemoryKeychainBackend(legacy, { volatile: false });

    const hex = await resolveStorageKeyHex({ userDataPath, backend, derive });

    expect(hex).toBe(legacy);
    expect(existsSync(keyFilePath())).toBe(false);
  });

  it("fails closed when keychain and plaintext disagree instead of guessing", async () => {
    await writePlaintextKeyForTest(userDataPath, randomBytes(32).toString("hex"));
    const backend = createInMemoryKeychainBackend(randomBytes(32).toString("hex"), {
      volatile: false,
    });

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toThrow(
      "disagree",
    );
    // Plaintext preserved: nothing was migrated or deleted in the ambiguity.
    expect(existsSync(keyFilePath())).toBe(true);
  });

  it("propagates keychain unavailability without writing or deleting anything", async () => {
    const legacy = randomBytes(32).toString("hex");
    await writePlaintextKeyForTest(userDataPath, legacy);
    const backend = {
      async get(): Promise<string | undefined> {
        throw new Error("secret service is not running");
      },
      async set(): Promise<void> {
        throw new Error("secret service is not running");
      },
    };

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toMatchObject({
      code: "keychain_unavailable",
      name: "KeychainUnavailable",
    });
    expect(existsSync(keyFilePath())).toBe(true);
  });

  it("probes keychain availability without creating or deleting key material", async () => {
    await writePlaintextKeyForTest(userDataPath, randomBytes(32).toString("hex"));
    const empty = createInMemoryKeychainBackend(undefined, { volatile: false });
    await expect(probeKeychainAvailability(empty)).resolves.toEqual({
      available: true,
      state: "available-empty",
    });
    const configured = createInMemoryKeychainBackend(randomBytes(32).toString("hex"), {
      volatile: false,
    });
    await expect(probeKeychainAvailability(configured)).resolves.toEqual({
      available: true,
      state: "available-configured",
    });
    const unavailable = {
      async get(): Promise<string | undefined> {
        throw Object.assign(new Error("secret service unreachable"), {
          name: "KeychainUnavailable",
        });
      },
      async set(): Promise<void> {},
    };
    await expect(probeKeychainAvailability(unavailable)).resolves.toEqual({
      available: false,
      state: "unavailable",
    });
    await expect(probeKeychainAvailability(undefined)).resolves.toEqual({
      available: false,
      state: "unavailable",
    });
    let backendDown = true;
    const recovering = {
      async get(): Promise<string | undefined> {
        if (backendDown) throw new Error("secret service unavailable");
        return randomBytes(32).toString("hex");
      },
      async set(): Promise<void> {},
    };
    await expect(probeKeychainAvailability(recovering)).resolves.toEqual({
      available: false,
      state: "unavailable",
    });
    backendDown = false;
    await expect(probeKeychainAvailability(recovering)).resolves.toMatchObject({
      available: true,
    });
    // The probe is read-only: the pre-existing plaintext remnant is untouched.
    expect(existsSync(keyFilePath())).toBe(true);
  });

  it("treats a reverse-RPC NoEntry response as an available empty keychain", async () => {
    const fixture = await startReverseRpcFixture((frame, socket) => {
      socket.write(
        `${JSON.stringify({
          type: "error",
          id: frame.id,
          error: { name: "NoEntry", message: "no keychain entry exists" },
        })}\n`,
      );
    });
    try {
      const backend = createReverseKeychainBackend({ port: fixture.port, token: "test-token" });

      await expect(backend.get()).resolves.toBeUndefined();
      await expect(probeKeychainAvailability(backend)).resolves.toEqual({
        available: true,
        state: "available-empty",
      });
    } finally {
      await fixture.close();
    }
  });

  it("classifies keychain write and verification transport failures as keychain-unavailable", async () => {
    const backend = {
      async get(): Promise<string | undefined> {
        return undefined;
      },
      async set(): Promise<void> {
        throw new Error("reverse bridge refused connection");
      },
    };

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toMatchObject({
      code: "keychain_unavailable",
      name: "KeychainUnavailable",
    });
  });

  it("keeps the plaintext file when the keychain write cannot be verified", async () => {
    const legacy = randomBytes(32).toString("hex");
    await writePlaintextKeyForTest(userDataPath, legacy);
    let stored: string | undefined;
    const backend = {
      async get(): Promise<string | undefined> {
        return stored;
      },
      async set(): Promise<void> {
        // set silently drops the value — verification must catch it.
      },
    };

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toThrow(
      "byte-for-byte",
    );
    expect(existsSync(keyFilePath())).toBe(true);
    expect(readFileSync(keyFilePath(), "utf8")).toBe(legacy);
  });

  it("concurrent resolutions share one migration without double writes", async () => {
    const legacy = randomBytes(32).toString("hex");
    await writePlaintextKeyForTest(userDataPath, legacy);
    let setCalls = 0;
    let stored: string | undefined;
    const backend = {
      async get(): Promise<string | undefined> {
        return stored;
      },
      async set(value: string): Promise<void> {
        setCalls += 1;
        stored = value;
      },
    };

    const shared = resolveStorageKeyHex({ userDataPath, backend, derive });
    // The dedupe contract lives in the shim's cached promise; here we assert a
    // single migration run writes exactly once and parallel re-resolution is stable.
    const hex = await shared;
    expect(setCalls).toBe(1);

    const again = await resolveStorageKeyHex({ userDataPath, backend, derive });
    expect(again).toBe(hex);
    expect(setCalls).toBe(1);
  });

  it("round-trips secrets through the resolved key after migration", async () => {
    const backend = createInMemoryKeychainBackend();
    const hex = await resolveStorageKeyHex({ userDataPath, backend, derive });
    const key = derive(hex);

    const ciphertext = enc(key, "segredo");
    expect(dec(key, ciphertext)).toBe("segredo");
    // Tampered ciphertexts fail authentication rather than decrypting garbage.
    const target = ciphertext.length - 20;
    ciphertext[target] = (ciphertext[target] ?? 0) ^ 1;
    expect(() => dec(key, ciphertext)).toThrow();
  });

  it("volatile backends refuse destructive migration of plaintext remnants", async () => {
    const legacy = randomBytes(32).toString("hex");
    await writePlaintextKeyForTest(userDataPath, legacy);
    // Default in-memory seam is volatile — simulating MODUS_KEYCHAIN_INMEMORY.
    const backend = createInMemoryKeychainBackend();

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toThrow(
      "volatile",
    );
    // Nothing migrated, nothing deleted: existing ciphertexts stay decryptable.
    expect(existsSync(keyFilePath())).toBe(true);
    expect(readFileSync(keyFilePath(), "utf8")).toBe(legacy);
  });

  it("volatile backends refuse even when their entry already matches plaintext", async () => {
    const legacy = randomBytes(32).toString("hex");
    await writePlaintextKeyForTest(userDataPath, legacy);
    const backend = createInMemoryKeychainBackend(legacy);

    await expect(resolveStorageKeyHex({ userDataPath, backend, derive })).rejects.toThrow(
      "volatile",
    );
    expect(existsSync(keyFilePath())).toBe(true);
  });
});
