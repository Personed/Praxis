import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(join(__dirname, path), "utf8");
}

describe("packaged keychain/CSP release evidence", () => {
  it("triggers the sidecar probe only through the explicit packaged-probe env", () => {
    const index = source("./index.ts");
    expect(index).toContain('process.env.MODUS_PACKAGED_SECURITY_PROBE === "1"');
    expect(index).toContain("runPackagedSecurityProbe");
  });

  it("keeps probe output free of key material and ciphertext values", () => {
    const probe = source("./packaged-security-probe.ts");
    expect(probe).toContain('keychainBackend: "reverse-rpc"');
    expect(probe).toContain("plaintextKeyAbsent");
    expect(probe).not.toContain("keyHex");
    expect(probe).not.toContain("ciphertext:");
    expect(probe).not.toContain("PROBE_TEXT,");
  });

  it("runs the packaged probe in macOS and Windows release jobs before upload", () => {
    const workflow = source("../../../../.github/workflows/release.yml");
    const validator = source("../../scripts/verify-packaged-security-probe.mjs");
    expect(workflow).toContain("Validate packaged keychain and CSP probe");
    expect(workflow).toContain("if: runner.os == 'macOS' || runner.os == 'Windows'");
    expect(workflow).toContain("node apps/desktop/scripts/verify-packaged-security-probe.mjs");
    expect(workflow.indexOf("Validate packaged keychain and CSP probe")).toBeLessThan(
      workflow.indexOf("Upload bundles"),
    );
    expect(validator).toContain('MODUS_PACKAGED_SECURITY_PROBE: "1"');
    expect(validator).toContain('["outcome", "pass"]');
    expect(validator).toContain('["plaintextKeyAbsent", true]');
    expect(validator).toContain("report.csp?.valid !== true");
  });

  it("installs the Windows NSIS package and executes the installed binary", () => {
    const validator = source("../../scripts/verify-packaged-security-probe.mjs");
    expect(validator).toContain('["/S"]');
    expect(validator).toContain('"Modus"');
    expect(validator).toContain("modus.exe");
    expect(validator).toContain("uninstall.exe");
    expect(validator).toContain("taskkill");
  });

  it("keeps the validator bound to the exact runtime platform, architecture and fresh report", () => {
    const validator = source("../../scripts/verify-packaged-security-probe.mjs");
    expect(validator).toContain('["platform", platform]');
    expect(validator).toContain("report.arch !== process.arch");
    expect(validator).toContain("report probeEpoch is stale or invalid");
  });

  it("requires the packaged migration, keychain-only and disagreement evidence chain", () => {
    const validator = source("../../scripts/verify-packaged-security-probe.mjs");
    const probe = source("./packaged-security-probe.ts");
    const linuxWorkflow = source("../../../../.github/workflows/packaged-security-probe-linux.yml");
    for (const label of ["migration", "keychain-only", "disagreement"]) {
      expect(validator).toContain(`"${label}"`);
    }
    expect(validator).toContain("seedPlaintextKey(migration.userData, migrationKeyHex)");
    expect(validator).toContain("validateMigrationReport");
    expect(validator).toContain("validateKeychainOnlyReport");
    expect(validator).toContain("validateDisagreementReport");
    expect(validator).toContain("plaintextRemnantRemoved");
    expect(validator).toContain("keychainOnlyDecryption");
    expect(validator).toContain("plaintext-remnant=preserved");
    expect(probe).toContain("MODUS_SECURITY_PROBE_MIGRATION_CIPHERTEXT_HEX");
    expect(probe).toContain("preseededCiphertextDecrypts");
    expect(probe).not.toContain("MODUS_SECURITY_PROBE_MIGRATION_KEY");
    expect(linuxWorkflow).toContain("keychain-only-packaged-security-probe-report.json");
    expect(linuxWorkflow).toContain("disagreement-packaged-security-probe-report.json");
    expect(linuxWorkflow).toContain("plaintextRemnantRemoved: true");
    expect(linuxWorkflow).toContain("keychainOnlyDecryption !== true");

    const keyringFixture = source("../../scripts/setup-linux-test-keyring.sh");
    expect(keyringFixture).toContain("gnome-keyring-daemon --unlock --components=secrets");
    expect(keyringFixture).toContain('eval "$keyring_environment"');
    expect(keyringFixture).toContain("org.freedesktop.DBus.NameHasOwner");
    expect(keyringFixture).toContain("org.freedesktop.DBus.Peer.Ping");
    expect(keyringFixture).toContain("mktemp -d");
  });

  it("requires the Linux negative control to prove visible keychain classification and guidance", () => {
    const negative = source("../../scripts/verify-packaged-security-probe-negative.mjs");
    const probe = source("./packaged-security-probe.ts");
    const shim = source("./electron-shim.ts");
    expect(shim).toContain("(await probeKeychainAvailability(keychainBackend())).available");
    expect(probe).toContain("KeychainUnavailableError");
    expect(probe).toContain(
      'failureCode: isKeychainUnavailableError(error) ? "keychain_unavailable" : undefined',
    );
    expect(negative).toContain('report.failureCode !== "keychain_unavailable"');
    expect(negative).toContain("start or unlock the Secret Service keyring");
    expect(negative).toContain("did not fall back to plaintext");
    expect(negative).toContain('DBUS_SESSION_BUS_ADDRESS = "disabled:"');
    expect(negative).toContain("encryption reported available without a secret service");
  });

  it("has explicit exact-SHA desktop probe lanes for macOS and Windows", () => {
    const workflow = source("../../../../.github/workflows/packaged-security-probe-linux.yml");
    expect(workflow).toContain("desktopAuthorization");
    expect(workflow).toContain("RUN_PACKAGED_SECURITY_PROBE_DESKTOP");
    expect(workflow).toContain("execute-desktop");
    expect(workflow).toContain("macos-15");
    expect(workflow).toContain("windows-latest");
    expect(workflow).toContain("verify-packaged-security-probe.mjs");
    expect(workflow).toContain("keychain-only-packaged-security-probe-report.json");
    expect(workflow).toContain("disagreement-packaged-security-probe-report.json");
    expect(workflow).toContain("migrationEvidence?.plaintextRemnantRemoved");
  });

  it("keeps runtime CSP/Doom evidence probe-only, variant-controlled and fail-closed", () => {
    const shell = source("../../src-tauri/src/lib.rs");
    const probeHook = source("../../src-tauri/src/security_runtime_probe.js");
    const probeRuntime = source("../../src-tauri/src/security_runtime_probe.rs");
    const validator = source("../../scripts/verify-packaged-security-probe.mjs");
    const artifactGate = source("../../scripts/verify-security-runtime-artifacts.mjs");
    const linuxWorkflow = source("../../../../.github/workflows/packaged-security-probe-linux.yml");
    const runtime = source("../renderer/src/features/doom/runtime.ts");
    const startupReport = source("../renderer/src/app/startup-report.ts");
    const wsTransport = source("../renderer/src/tauri/ws-transport.ts");

    expect(shell).toContain("security_runtime_probe::initialization_script()");
    expect(shell).toContain("security_runtime_probe::is_event_request");
    expect(probeRuntime).toContain('MODUS_SECURITY_RUNTIME_PROBE").ok().as_deref() == Some("1")');
    expect(probeRuntime).toContain("no-unsafe-eval");
    expect(probeRuntime).toContain("no-localhost-wildcard");
    expect(probeHook).toContain("window.top !== window");
    expect(probeHook).toContain("securitypolicyviolation");
    expect(probeHook).toContain("csp-effective");
    expect(probeHook).toContain("doom-csp-effective");
    expect(probeHook).toContain("sidecar-websocket-open");
    expect(probeHook).toContain("new Proxy(NativeWebSocket");
    expect(probeHook).toContain("doom-game-ready");
    expect(runtime).toContain('emitDoomSecurityProbeEvent("doom-game-ready"');
    expect(startupReport).toContain('probe?.emit?.("renderer-boot"');
    expect(startupReport).toContain('"renderer.first-commit"');
    expect(wsTransport).toContain("window.__MODUS_SECURITY_RUNTIME_PROBE__");
    expect(wsTransport).toContain("void connect(port, token).catch");
    for (const variant of ["baseline", "no-unsafe-eval", "no-localhost-wildcard"]) {
      expect(validator).toContain(`"${variant}"`);
    }
    expect(validator).toContain("validateRuntimeReport");
    expect(validator).toContain("productionProofVariant");
    expect(validator).toContain("sidecar websocket did not open without localhost wildcard");
    expect(validator).toContain("connect-src CSP violation without localhost wildcard");
    expect(validator).toContain("measurementComplete: true");
    expect(validator).toContain("requiredSignalsMissing");
    expect(validator).toContain("security-runtime-events.jsonl");
    expect(artifactGate).toContain("effective CSP does not prove requested variant");
    expect(artifactGate).toContain("missing sidecar websocket outcome");
    expect(artifactGate).toContain("connect-src violation recorded without localhost wildcard");
    expect(artifactGate).toContain("missing Doom terminal outcome");
    expect(artifactGate).toContain("token=");
    expect(artifactGate).toContain("sourceSha");
    expect(artifactGate).toContain("expected exact GITHUB_SHA");
    expect(linuxWorkflow).toContain(
      "verify-security-runtime-artifacts.mjs packaged-security-probe/diagnostics",
    );
  });
});
