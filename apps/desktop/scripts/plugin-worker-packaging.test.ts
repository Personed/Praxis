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
    const reportValidator = source("./validate-linux-plugin-probe-report.py");

    expect(releaseWorkflow).toContain("verify-linux-packaged-plugin-probe.sh");
    expect(releaseWorkflow).toContain("xvfb");
    expect(releaseWorkflow).toContain("dbus-user-session");
    expect(probeScript).toContain("systemd-run --user --scope");
    expect(probeScript).toContain("-p Delegate=yes");
    expect(probeScript).not.toContain("run-in-delegated-seed");
    expect(probeScript).not.toContain('"$root/seed/cgroup.procs"');
    expect(probeScript).toContain("print_scope_evidence");
    expect(probeScript).toContain("scope-cgroup.subtree_control");
    expect(reportValidator).toContain("delegatedRoot");
    expect(reportValidator).toContain("delegatedSubtreeControl");
    expect(reportValidator).toContain("workerCgroupPaths");
    expect(reportValidator).toContain("workerAppArmorLabels");
    expect(probeScript).toContain("command -v aa-exec");
    expect(probeScript).toContain('"$aa_exec" -p modus');
    expect(reportValidator).toContain("post-drain seed under the transient scope");
    expect(reportValidator).toContain('"bootUnderCsp": True');
    expect(reportValidator).toContain('"landlockNegative": True');
    expect(reportValidator).toContain('"seccompNegative": True');
    expect(reportValidator).toContain('"handshake": True');
    expect(reportValidator).toContain('"teardown": True');
    expect(probeScript).toContain("non-delegated boot probe unexpectedly passed");
    const negative = probeScript.match(/run_negative\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(negative).toContain("modus-plugin-negative-$PPID.scope");
    expect(negative).toContain("systemd-run --user --scope");
    expect(negative).not.toContain("-p Delegate=yes");
    expect(negative).toContain('systemctl --user stop "$unit"');
    expect(negative).not.toContain('kill "$launcher"');
    expect(probeScript).toContain("modus-plugin-sandbox-probe");
    expect(probeScript).toContain("--mode sec12");
    expect(probeScript).toContain("validate-linux-plugin-probe-report.py");
    expect(reportValidator).toContain("len(workers) != len(labels)");
    expect(reportValidator).toContain("len(workers) != expected_count");
    expect(reportValidator).toContain("for name, probe in probes.items()");
    expect(reportValidator).not.toContain("fsReadEtcPasswd");
    expect(reportValidator).not.toContain("!= 4");
  });

  it("prepares a real .deb install, upgrade, and purge probe", () => {
    const probeScript = source("./verify-linux-deb-installation-probe.sh");

    expect(probeScript).toContain("apt-get install -y");
    expect(probeScript).toContain("apt-get purge -y");
    expect(probeScript).toContain("dpkg-deb --root-owner-group -b");
    expect(probeScript).toContain("probe-stale-upgrade-file");
    expect(probeScript).toContain("probe-stale-upgrade-binary");
    expect(probeScript).toContain("md5sum");
    expect(probeScript).toContain("dpkg -V");
    expect(probeScript).toContain("not found");
    expect(probeScript).toContain("expected exactly one package-owned executable");
    expect(probeScript).toContain("bin/modus-plugin-execution-supervisor");
    expect(probeScript).toContain("bin/modus-plugin-worker");
    expect(probeScript).toContain("bin/modus-plugin-sandbox-probe");
    expect(probeScript).toContain("install-probe-old-install=pass");
    expect(probeScript).toContain("install-probe-upgrade=pass stale-sentinels-removed=yes");
    expect(probeScript).toContain("install-probe-fresh-install=pass");
    expect(probeScript).toContain("install-probe-fresh-purge=pass");
  });

  it("packages AppArmor atomically with the modus installation gate", () => {
    const config = source("../src-tauri/tauri.conf.json");
    const profile = source("../src-tauri/apparmor/modus");
    const preinst = source("../src-tauri/apparmor/preinst");
    const postinst = source("../src-tauri/apparmor/postinst");
    const prerm = source("../src-tauri/apparmor/prerm");
    const releaseWorkflow = source("../../../.github/workflows/release.yml");
    const bootProbe = source("./verify-linux-packaged-plugin-probe.sh");
    const installProbe = source("./verify-linux-deb-installation-probe.sh");

    expect(config).toContain('"linux"');
    expect(config).toContain('"deb"');
    expect(config).toContain('"apparmor"');
    expect(config).toContain('"/etc/apparmor.d/modus": "apparmor/modus"');
    expect(config).toContain('"preInstallScript": "apparmor/preinst"');
    expect(config).toContain('"postInstallScript": "apparmor/postinst"');
    expect(config).toContain('"preRemoveScript": "apparmor/prerm"');
    expect(profile).toContain("profile modus /usr/bin/modus");
    expect(profile).toContain("abi <abi/4.0>,");
    expect(profile).toContain("flags=(default_allow)");
    expect(profile).toContain("userns,");
    // Mediation detection is factual: the sysctl VALUE (1) gates everything,
    // never mere existence — on Ubuntu 22.04 the sysctl exists with value 0.
    // preinst capability-probes before unpack with an unpredictable mktemp
    // directory (predictable root-owned /tmp paths are a symlink-attack
    // surface), never recommends weakening kernel mediation, and test seams
    // are inert without the explicit unlock flag.
    expect(preinst).toContain("mktemp -d");
    expect(preinst).not.toContain("disable it before installing");
    expect(preinst).toContain("MODUS_APPARMOR_TEST_SEAMS");
    expect(postinst).toContain("MODUS_APPARMOR_TEST_SEAMS");
    expect(prerm).toContain("MODUS_APPARMOR_TEST_SEAMS");
    // Debian Policy orders only configuration for Depends; preinst needs
    // Pre-Depends, which Tauri does not expose — the deterministic pipeline
    // postprocess rewrites control, wired in every deb-building workflow.
    const postprocess = source("./postprocess-linux-deb-predepends.mjs");
    expect(postprocess).toContain("Pre-Depends: apparmor");
    expect(postprocess).toContain("writeAr");
    for (const workflowPath of [
      "../../../.github/workflows/release.yml",
      "../../../.github/workflows/packaged-security-probe-linux.yml",
      "../../../.github/workflows/rev003-hidden-view-probe.yml",
      "../../../.github/workflows/review-smoke-image-build.yml",
    ]) {
      expect(source(workflowPath)).toContain("postprocess-linux-deb-predepends.mjs");
    }
    // The npm lifecycle integration covers local/official builds that do not
    // invoke the workflow steps: `npm run build:tauri` auto-runs the
    // postprocessor, which is a documented no-op when no .deb exists and
    // idempotent on re-run.
    const packageJson = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(packageJson.scripts["postbuild:tauri"]).toBe(
      "node scripts/postprocess-linux-deb-predepends.mjs",
    );
    // The packaged Linux probe workflow executes a factual host-minimal apt
    // transaction: apparmor absent at start, single-transaction install.
    const probeWorkflow = source("../../../.github/workflows/packaged-security-probe-linux.yml");
    expect(probeWorkflow).toContain("verify-host-minimal-apt-transaction.sh");
    const hostMinimal = source("./verify-host-minimal-apt-transaction.sh");
    expect(hostMinimal).toContain("apt-get purge -y apparmor");
    expect(hostMinimal).toContain("apt-get install -y");
    expect(hostMinimal).toContain("FAIL-CLOSED");
    expect(preinst).toContain('-Q "$probe_policy"');
    expect(preinst).toContain("Ubuntu 24.04+");
    expect(preinst).toContain("userns");
    expect(preinst).toContain("default_allow");
    expect(postinst).toContain("-r /etc/apparmor.d/modus");
    expect(postinst).toContain("apparmor_restrict_unprivileged_userns");
    expect(postinst).toContain('= "1"');
    expect(postinst).toContain("exit 1");
    expect(prerm).toContain("-R /etc/apparmor.d/modus");
    expect(prerm).toContain("MODUS_PROFILES_PATH");
    // No script may treat bare existence of the sysctl as active mediation.
    for (const maintainerScript of [preinst, postinst]) {
      expect(maintainerScript).toContain('= "1"');
    }
    expect(releaseWorkflow).not.toContain("sysctl kernel.apparmor_restrict_unprivileged_userns=0");
    expect(bootProbe).toContain("apt-get install -y");
    expect(bootProbe).toContain("binary=/usr/bin/modus");
    const reportValidator = source("./validate-linux-plugin-probe-report.py");
    expect(reportValidator).toContain("workerAppArmorLabels");
    expect(bootProbe).toContain("command -v aa-exec");
    expect(bootProbe).toContain('"$aa_exec" -p modus');
    expect(installProbe).toContain("assert_apparmor_state loaded");
    expect(installProbe).toContain("assert_apparmor_state unloaded");
  });

  it("renames the installed binary to modus and validates upgrade cleanup", () => {
    const cargo = source("../src-tauri/Cargo.toml");
    const nsis = source("../src-tauri/nsis/electron-migration.nsh");
    const releaseWorkflow = source("../../../.github/workflows/release.yml");
    const probeScript = source("./verify-linux-deb-installation-probe.sh");

    expect(cargo).toContain('name = "modus"');
    expect(cargo).toContain('path = "src/main.rs"');
    expect(nsis).toContain('Delete /REBOOTOK "$INSTDIR\\app.exe"');
    expect(nsis).not.toContain('Delete /REBOOTOK "$INSTDIR\\Modus.exe"');
    expect(nsis).toContain("nsis_tauri_utils::RunAsUser");
    expect(nsis).toContain("MAINBINARYNAME");
    expect(releaseWorkflow).toContain("sudo apt-get update");
    expect(releaseWorkflow).toContain("verify-modus-package-namespace.mjs");
    expect(releaseWorkflow).toContain("verify-linux-deb-installation-probe.sh");
    const ciWorkflow = source("../../../.github/workflows/ci.yml");
    expect(ciWorkflow).toContain("Validate Linux modus package namespace");
    const namespaceProbe = source("./verify-modus-package-namespace.mjs");
    expect(namespaceProbe).toContain("apt-cache");
    expect(namespaceProbe).toContain("const timeoutMs = 30_000");
    expect(namespaceProbe).toContain("elpa-modus-themes");
    expect(namespaceProbe).not.toContain("packages.ubuntu.com");
    expect(namespaceProbe).toContain("backoffMs *= 2");
    expect(namespaceProbe).toContain("attempt ${attempt}/${attempts} failed");
    expect(namespaceProbe).toContain("package search failed after ${attempts} attempts");
    expect(namespaceProbe).not.toContain("process.exit(0)");
    const reportValidator = source("./validate-linux-plugin-probe-report.py");
    const prCiBootProbe = source("./verify-linux-pr-ci-plugin-boot-probe.sh");
    expect(prCiBootProbe).toContain(
      "sudo apparmor_parser -r apps/desktop/src-tauri/apparmor/modus",
    );
    expect(prCiBootProbe).toContain('"$1" -p modus -- "$2" --boot-probe');
    expect(reportValidator).toContain("workerAppArmorLabels");
    expect(prCiBootProbe).toContain(
      'sudo cp "$work/bin/modus-plugin-execution-supervisor" /usr/bin/modus',
    );
    expect(prCiBootProbe).toContain("sudo rm -f /usr/bin/modus /usr/bin/modus-plugin-worker");
    expect(prCiBootProbe).not.toContain("apparmor_restrict_unprivileged_userns");
    expect(probeScript).toContain('mv "$old_root/usr/bin/modus" "$old_root/usr/bin/app"');
    expect(probeScript).toContain('if [[ "$binary_path" == "$old_installed_binary" ]]');
    expect(probeScript).toContain('echo "upgrade left the old binary path $old_installed_binary"');
    expect(probeScript).toContain("share\\/applications");
    expect(probeScript).toContain("Exec does not invoke the");
    expect(probeScript).toContain("Exec references the wrong");
    expect(probeScript).toContain("assert_installed_layout app");
    expect(probeScript).toContain("assert_installed_layout modus");
  });

  it("keeps SEC-12 Rust scenarios and probe bootstrap consumption structurally aligned", () => {
    const supervisor = source("../../../crates/plugin-execution-supervisor/src/lib.rs");
    const sandboxProbe = source(
      "../../../crates/plugin-sandbox-probe/src/bin/modus-plugin-sandbox-probe.rs",
    );
    const scenarioBlock = supervisor.match(
      /for \(generation, scenario\) in \[([\s\S]*?)\]\s*\{/,
    )?.[1];
    expect(scenarioBlock).toBeTruthy();
    const rustScenarios = Array.from(
      scenarioBlock?.matchAll(/\(\d+(?:_u64)?,\s*"([^"]+)"/g) ?? [],
      (match) => match[1],
    );
    const probeBootstraps = Array.from(
      sandboxProbe.matchAll(/scenario_pass\(&stdout,\s*"([^"]+)"/g),
      (match) => match[1],
    );
    const probeKeys = Array.from(
      sandboxProbe.matchAll(/^\s*"([^"]+)": (?:fs_|fatal_)probe_report/gm),
      (match) => match[1],
    );
    const expectedScenarioProbes = {
      filesystem: ["fsReadEtcPasswd", "fsWriteOutsideScope"],
      socket: ["socket"],
      exec: ["exec"],
      mount: ["mount"],
    };
    expect(rustScenarios).toEqual(Object.keys(expectedScenarioProbes));
    expect(probeBootstraps).toEqual(rustScenarios);
    expect(probeKeys).toEqual(Object.values(expectedScenarioProbes).flat());
    const prCiBootProbe = source("./verify-linux-pr-ci-plugin-boot-probe.sh");
    const packagedProbe = source("./verify-linux-packaged-plugin-probe.sh");
    for (const script of [prCiBootProbe, packagedProbe]) {
      expect(script).toContain("validate-linux-plugin-probe-report.py");
      expect(script).toContain("--mode sec12");
    }
    expect(prCiBootProbe).toContain("-p plugin-sandbox-probe");
    expect(prCiBootProbe).not.toContain("len(workers or [])");
    expect(packagedProbe).not.toContain("len(workers or [])");
  });
});
