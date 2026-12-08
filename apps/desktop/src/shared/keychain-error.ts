export const KEYCHAIN_UNAVAILABLE_MESSAGE =
  "Praxis cannot access the OS keychain/secure storage. On Linux, start or unlock the Secret Service keyring (for example GNOME Keyring), then try again. Praxis did not fall back to plaintext secret storage.";

/** Structural classifier: reverse-RPC errors crossing the bridge are plain Errors. */
export function isKeychainUnavailableError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const fields = error as { code?: unknown; name?: unknown };
  return fields.code === "keychain_unavailable" || fields.name === "KeychainUnavailable";
}

export class KeychainUnavailableError extends Error {
  readonly code = "keychain_unavailable";

  constructor(message = KEYCHAIN_UNAVAILABLE_MESSAGE, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "KeychainUnavailable";
  }
}
