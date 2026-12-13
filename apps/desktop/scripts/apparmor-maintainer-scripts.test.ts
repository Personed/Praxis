import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const apparmorDir = fileURLToPath(new URL("../src-tauri/apparmor/", import.meta.url));

interface Harness {
  dir: string;
  sysctlPath: string;
  profilesPath: string;
  parserPath: string;
  parserLog: string;
  env: NodeJS.ProcessEnv;
}

function writeSysctl(harness: Harness, value: string | null) {
  if (value === null) {
    return;
  }
  writeFileSync(harness.sysctlPath, `${value}\n`);
}

function writeParser(
  harness: Harness,
  behavior: { compileProbeRc?: number; removeRc?: number; missing?: boolean },
) {
  if (behavior.missing) {
    return;
  }
  const compileRc = behavior.compileProbeRc ?? 0;
  const removeRc = behavior.removeRc ?? 0;
  writeFileSync(
    harness.parserPath,
    `#!/bin/sh
echo "$@" >> "${harness.parserLog}"
case "$1" in
  -Q) exit ${compileRc} ;;
  -R) exit ${removeRc} ;;
esac
exit 0
`,
  );
  chmodSync(harness.parserPath, 0o755);
}

function makeHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "modus-apparmor-test-"));
  const sysctlPath = join(dir, "sysctl");
  const profilesPath = join(dir, "profiles");
  const parserPath = join(dir, "fake-parser");
  const parserLog = join(dir, "parser.log");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MODUS_APPARMOR_TEST_SEAMS: "1",
    MODUS_SYSCTL_PATH: sysctlPath,
    MODUS_PROFILES_PATH: profilesPath,
    MODUS_APPARMOR_PARSER: parserPath,
    TMPDIR: dir,
  };
  mkdirSync(dir, { recursive: true });
  return { dir, sysctlPath, profilesPath, parserPath, parserLog, env };
}

function run(script: string, harness: Harness, args: string[] = []) {
  const result = spawnSync("sh", [join(apparmorDir, script), ...args], {
    env: harness.env,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

function parserInvocations(harness: Harness): string {
  try {
    return readFileSync(harness.parserLog, "utf8");
  } catch {
    return "";
  }
}

describe("apparmor maintainer scripts factual mediation lifecycle", () => {
  it("sysctl absent: install allowed, postinst does not load, purge not blocked", () => {
    const harness = makeHarness();
    writeSysctl(harness, null);
    writeParser(harness, {});

    expect(run("preinst", harness).status).toBe(0);

    const post = run("postinst", harness);
    expect(post.status).toBe(0);
    expect(parserInvocations(harness)).not.toContain("-r /etc/apparmor.d/modus");

    const prerm = run("prerm", harness, ["purge"]);
    expect(prerm.status).toBe(0);
    expect(parserInvocations(harness)).not.toContain("-R");
  });

  it("sysctl 0: install allowed, postinst does not load, purge not blocked", () => {
    const harness = makeHarness();
    writeSysctl(harness, "0");
    writeParser(harness, {});

    expect(run("preinst", harness).status).toBe(0);

    const post = run("postinst", harness);
    expect(post.status).toBe(0);
    expect(parserInvocations(harness)).not.toContain("-r /etc/apparmor.d/modus");

    const prerm = run("prerm", harness, ["purge"]);
    expect(prerm.status).toBe(0);
    expect(parserInvocations(harness)).not.toContain("-R");
  });

  it("sysctl 1 + capable parser: preinst allows, postinst loads, prerm removes when loaded", () => {
    const harness = makeHarness();
    writeSysctl(harness, "1");
    writeParser(harness, { compileProbeRc: 0 });

    expect(run("preinst", harness).status).toBe(0);
    expect(parserInvocations(harness)).toContain("-Q");

    const post = run("postinst", harness);
    expect(post.status).toBe(0);
    expect(parserInvocations(harness)).toContain("-r /etc/apparmor.d/modus");

    writeFileSync(harness.profilesPath, "modus (enforce)\nother (enforce)\n");
    const prerm = run("prerm", harness, ["remove"]);
    expect(prerm.status).toBe(0);
    expect(parserInvocations(harness)).toContain("-R /etc/apparmor.d/modus");
  });

  it("sysctl 1 + parser that rejects userns/default_allow: preinst fails before unpack with factual requirement", () => {
    const harness = makeHarness();
    writeSysctl(harness, "1");
    writeParser(harness, { compileProbeRc: 1 });

    const pre = run("preinst", harness);
    expect(pre.status).not.toBe(0);
    expect(pre.stderr).toContain("Ubuntu 24.04");
    expect(pre.stderr).toContain("ABI 4");
    expect(pre.stderr).toContain("apparmor_restrict_unprivileged_userns=1");
    // Capability is probed through actual compilation, never command existence.
    expect(parserInvocations(harness)).toContain("-Q");
  });

  it("purge when the profile was never loaded is not blocked and does not remove", () => {
    const harness = makeHarness();
    writeSysctl(harness, "1");
    writeParser(harness, {});
    writeFileSync(harness.profilesPath, "other (enforce)\n");

    const prerm = run("prerm", harness, ["purge"]);
    expect(prerm.status).toBe(0);
    expect(parserInvocations(harness)).not.toContain("-R");
  });

  it("purge with a loaded profile whose removal fails fails honestly", () => {
    const harness = makeHarness();
    writeSysctl(harness, "1");
    writeParser(harness, { removeRc: 1 });
    writeFileSync(harness.profilesPath, "modus (enforce)\n");

    const prerm = run("prerm", harness, ["purge"]);
    expect(prerm.status).not.toBe(0);
    expect(parserInvocations(harness)).toContain("-R /etc/apparmor.d/modus");
  });

  it("prerm decides on factual loaded state, not the current sysctl value", () => {
    const harness = makeHarness();
    // Profile was loaded when mediation was active; the user later turned
    // mediation off. The loaded profile must still be removed.
    writeSysctl(harness, "0");
    writeParser(harness, {});
    writeFileSync(harness.profilesPath, "modus (enforce)\n");

    const prerm = run("prerm", harness, ["remove"]);
    expect(prerm.status).toBe(0);
    expect(parserInvocations(harness)).toContain("-R /etc/apparmor.d/modus");
  });

  it("seams are factually inert without MODUS_APPARMOR_TEST_SEAMS=1: overrides ignored", () => {
    const harness = makeHarness();
    writeSysctl(harness, "1");
    writeParser(harness, { compileProbeRc: 0 });
    // Remove the unlock flag but keep every override: a non-seam execution
    // must use the real system paths, never the injected fixtures.
    delete harness.env.MODUS_APPARMOR_TEST_SEAMS;

    run("preinst", harness);
    run("postinst", harness);
    run("prerm", harness, ["purge"]);

    // The fake parser is never invoked: overrides are inert without the flag.
    expect(parserInvocations(harness)).toBe("");
  });
});
