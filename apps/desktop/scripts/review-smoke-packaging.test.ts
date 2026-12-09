import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("packaged Linux review smoke packaging contract", () => {
  it("gates Linux releases on the packaged review smoke after installation probes", () => {
    const releaseWorkflow = source("../../../.github/workflows/release.yml");
    const installStep = releaseWorkflow.indexOf("verify-linux-deb-installation-probe.sh");
    const smokeStep = releaseWorkflow.indexOf("verify-linux-packaged-review-smoke.sh");
    expect(installStep).toBeGreaterThanOrEqual(0);
    expect(smokeStep).toBeGreaterThan(installStep);
  });

  it("drives the installed package through delegated systemd, dbus, xvfb, reopening, and orphan checks", () => {
    const script = source("./verify-linux-packaged-review-smoke.sh");
    expect(script).toContain("apt-get install -y");
    expect(script).toContain("binary=/usr/bin/modus");
    expect(script).toContain("systemd-run --user --scope");
    expect(script).toContain("-p Delegate=yes");
    expect(script).toContain("dbus-run-session -- xvfb-run -a");
    expect(script).toContain("MODUS_REVIEW_SMOKE_PROBE=1");
    expect(script).toContain("MODUS_REVIEW_SMOKE_PROVIDER=mock");
    expect(script).toContain('MODUS_REVIEW_SMOKE_PHASE="$phase"');
    expect(script).toContain('repo_root=$(cd "$script_dir/../../.." && pwd)');
    expect(script).toContain("fixture-introduced-defect");
    expect(script).toContain("readyForCrossProcessVerify");
    expect(script).toContain("crossProcessReopenVerified");
    expect(script).toContain("sha256sum");
    expect(script).toContain("fixture-workspace-unchanged=pass");
    expect(script).toContain("pgrep -af");
    expect(script).toContain("docker -H unix:///run/kiri/docker.sock ps -q");
    expect(script).toContain("snapshot-staging-clean=pass");
    expect(script).toContain("/usr/lib/[Mm]odus/");
    expect(script).toContain("orphan-check=pass");
  });

  it("keeps the probe explicit, deterministic, plumbing-only, and inert without the opt-in env", () => {
    const probe = source("../src/sidecar/review-smoke-probe.ts");
    const sidecar = source("../src/sidecar/index.ts");
    expect(probe).toContain('env[PROBE_ENV] === "1"');
    expect(probe).toContain("plumbing-only packaged smoke");
    expect(probe).toContain("not verdict-quality evidence");
    expect(probe).toContain("productive-callsite");
    expect(probe).toContain("productive-review-start-ipc-handler");
    expect(probe).toContain("UI click-through is not exercised");
    expect(probe).toContain("websocket RPC transport");
    expect(probe).toContain('provider !== "mock"');
    expect(probe).toContain("gguf: false");
    expect(probe).toContain("secrets: false");
    expect(probe).toContain("synthetic durable workspace origin session");
    expect(probe).toContain("review:start");
    expect(probe).toContain("model:upsert-custom-provider");
    expect(probe).toContain("invokeProductIpcOverWebsocket");
    expect(probe).toContain("report.invocation.transport = admissionResult.transport");
    expect(probe).toContain("ReviewDeliveryStore");
    expect(probe).toContain("capture artifact durable across reopen");
    expect(probe).not.toContain("pending-callsite-adjudication");
    expect(probe).not.toContain("prepareReviewContextInvocation");
    expect(probe).not.toContain("startReviewContextExecution");
    expect(probe).not.toContain("collectReviewerChildOutput");
    expect(sidecar).toContain("runReviewSmokeProbeEntrypoint");
    expect(sidecar).toContain("rpcPort: rpc.port");
  });

  it("records main-window readiness in the Rust shell only for the explicit probe mode", () => {
    const rustProbe = source("../src-tauri/src/plugins/review_smoke_probe.rs");
    const shell = source("../src-tauri/src/lib.rs");
    expect(rustProbe).toContain('MODUS_REVIEW_SMOKE_PROBE").ok().as_deref() == Some("1")');
    expect(rustProbe).toContain("Without");
    expect(rustProbe).toContain("performs no filesystem I/O");
    expect(shell).toContain('record_boot_event("main-window-ready")');
    expect(shell).toContain('record_boot_event("window-built")');
  });
});
