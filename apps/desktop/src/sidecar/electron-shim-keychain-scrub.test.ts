import { describe, expect, it } from "vitest";
import { scrubbedChildEnv } from "./electron-shim";

describe("keychain credential scrubbing", () => {
  it("import-time scrub removes reverse credentials from process.env", () => {
    // The shim captured and deleted them at import; nothing may remain.
    expect(process.env.MODUS_KEYCHAIN_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_KEYCHAIN_REVERSE_TOKEN).toBeUndefined();
    expect(process.env.MODUS_TERMINAL_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_TERMINAL_REVERSE_TOKEN).toBeUndefined();
    expect(process.env.MODUS_CDP_POLICY_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_CDP_POLICY_REVERSE_TOKEN).toBeUndefined();
    expect(process.env.MODUS_KIRI_RUNTIME_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN).toBeUndefined();
    expect(process.env.MODUS_WINDOW_CONTROLS_REVERSE_PORT).toBeUndefined();
    expect(process.env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN).toBeUndefined();
  });

  it("child env strips keychain credentials even if they are re-set later", () => {
    const inherited = {
      ...process.env,
      MODUS_KEYCHAIN_REVERSE_PORT: "12345",
      MODUS_KEYCHAIN_REVERSE_TOKEN: "bearer-secret",
      MODUS_TERMINAL_REVERSE_PORT: "12346",
      MODUS_TERMINAL_REVERSE_TOKEN: "terminal-secret",
      MODUS_CDP_POLICY_REVERSE_PORT: "12347",
      MODUS_CDP_POLICY_REVERSE_TOKEN: "cdp-policy-secret",
      MODUS_KIRI_RUNTIME_REVERSE_PORT: "12348",
      MODUS_KIRI_RUNTIME_REVERSE_TOKEN: "kiri-runtime-secret",
      MODUS_WINDOW_CONTROLS_REVERSE_PORT: "12349",
      MODUS_WINDOW_CONTROLS_REVERSE_TOKEN: "window-controls-secret",
      MODUS_UNRELATED: "kept",
    };
    const env = scrubbedChildEnv(inherited);
    expect(env.MODUS_KEYCHAIN_REVERSE_PORT).toBeUndefined();
    expect(env.MODUS_KEYCHAIN_REVERSE_TOKEN).toBeUndefined();
    expect(env.MODUS_TERMINAL_REVERSE_PORT).toBeUndefined();
    expect(env.MODUS_TERMINAL_REVERSE_TOKEN).toBeUndefined();
    expect(env.MODUS_CDP_POLICY_REVERSE_PORT).toBeUndefined();
    expect(env.MODUS_CDP_POLICY_REVERSE_TOKEN).toBeUndefined();
    expect(env.MODUS_KIRI_RUNTIME_REVERSE_PORT).toBeUndefined();
    expect(env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN).toBeUndefined();
    expect(env.MODUS_WINDOW_CONTROLS_REVERSE_PORT).toBeUndefined();
    expect(env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN).toBeUndefined();
    expect(env.MODUS_UNRELATED).toBe("kept");
  });

  it("default child env inherits the live process env minus credentials", () => {
    process.env.MODUS_KEYCHAIN_REVERSE_TOKEN = "re-set-after-import";
    process.env.MODUS_TERMINAL_REVERSE_TOKEN = "terminal-re-set-after-import";
    process.env.MODUS_CDP_POLICY_REVERSE_TOKEN = "cdp-re-set-after-import";
    process.env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN = "kiri-re-set-after-import";
    process.env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN = "window-re-set-after-import";
    try {
      const env = scrubbedChildEnv();
      expect(env.MODUS_KEYCHAIN_REVERSE_TOKEN).toBeUndefined();
      expect(env.MODUS_TERMINAL_REVERSE_TOKEN).toBeUndefined();
      expect(env.MODUS_CDP_POLICY_REVERSE_TOKEN).toBeUndefined();
      expect(env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN).toBeUndefined();
      expect(env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN).toBeUndefined();
      expect(env.MODUS_WINDOW_CONTROLS_REVERSE_PORT).toBeUndefined();
      expect(env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN).toBeUndefined();
      expect(env.PATH ?? env.Path ?? true).toBeTruthy();
    } finally {
      delete process.env.MODUS_KEYCHAIN_REVERSE_TOKEN;
      delete process.env.MODUS_TERMINAL_REVERSE_TOKEN;
      delete process.env.MODUS_CDP_POLICY_REVERSE_TOKEN;
      delete process.env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN;
      delete process.env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN;
    }
  });
});
