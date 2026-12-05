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
});
