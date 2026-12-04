import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("Linux worker packaging contract", () => {
  it("builds and bundles the fixed supervisor and worker binaries together", () => {
    const workspace = source("../../../Cargo.toml");
    const buildScript = source("./build-plugin-supervisor.mjs");
    const stageScript = source("./stage-bundle-bin.mjs");
    const ciWorkflow = source("../../../.github/workflows/ci.yml");
    const releaseWorkflow = source("../../../.github/workflows/release.yml");

    expect(workspace).toContain('"crates/plugin-execution-worker"');
    expect(buildScript).toContain('"modus-plugin-execution-worker"');
    expect(buildScript).toContain('"modus-plugin-worker"');
    expect(buildScript).toContain('"plugin-sandbox-probe"');
    expect(buildScript).toContain('"modus-plugin-sandbox-probe"');
    expect(stageScript).toContain("modus-plugin-execution-supervisor");
    expect(stageScript).toContain("modus-plugin-worker");
    expect(stageScript).toContain("modus-plugin-sandbox-probe");
    expect(ciWorkflow).toContain("cargo test --locked -p modus-plugin-execution-worker");
    expect(ciWorkflow).toContain(
      "-p modus-plugin-execution-supervisor -p modus-plugin-execution-worker",
    );
    expect(releaseWorkflow).toContain("@modus/desktop run build");
    expect(releaseWorkflow).toContain("stage-bundle-bin.mjs");
  });

  it("gates Linux releases on delegated and non-delegated packaged boot probes", () => {
    const releaseWorkflow = source("../../../.github/workflows/release.yml");
    const probeScript = source("./verify-linux-packaged-plugin-probe.sh");

    expect(releaseWorkflow).toContain("verify-linux-packaged-plugin-probe.sh");
    expect(releaseWorkflow).toContain("xvfb");
    expect(releaseWorkflow).toContain("dbus-user-session");
    expect(probeScript).toContain("systemd-run --user --scope");
    expect(probeScript).toContain("-p Delegate=yes");
    expect(probeScript).not.toContain("run-in-delegated-seed");
    expect(probeScript).not.toContain('"$root/seed/cgroup.procs"');
    expect(probeScript).toContain("print_scope_evidence");
    expect(probeScript).toContain("scope-cgroup.subtree_control");
    expect(probeScript).toContain("delegatedRoot");
    expect(probeScript).toContain("delegatedSubtreeControl");
    expect(probeScript).toContain("workerCgroupPaths");
    expect(probeScript).toContain("post-drain seed under the transient scope");
    expect(probeScript).toContain('"bootUnderCsp": True');
    expect(probeScript).toContain('"landlockNegative": True');
    expect(probeScript).toContain('"seccompNegative": True');
    expect(probeScript).toContain('"handshake": True');
    expect(probeScript).toContain('"teardown": True');
    expect(probeScript).toContain("non-delegated boot probe unexpectedly passed");
    const negative = probeScript.match(/run_negative\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(negative).toContain("modus-plugin-negative-$PPID.scope");
    expect(negative).toContain("systemd-run --user --scope");
    expect(negative).not.toContain("-p Delegate=yes");
    expect(negative).toContain('systemctl --user stop "$unit"');
    expect(negative).not.toContain('kill "$launcher"');
    expect(probeScript).toContain("modus-plugin-sandbox-probe");
    expect(probeScript).toContain("fsReadEtcPasswd");
    expect(probeScript).toContain("fsWriteOutsideScope");
    expect(probeScript).toContain('"socket"');
    expect(probeScript).toContain('"exec"');
  });
});
