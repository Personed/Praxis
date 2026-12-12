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
    expect(probe).toContain('provider !== "mock" && provider !== "local"');
    expect(probe).toContain("gguf: false");
    expect(probe).toContain("secrets: false");
    expect(probe).toContain("synthetic durable workspace origin session");
    expect(probe).toContain("review:start");
    expect(probe).toContain("model:upsert-custom-provider");
    expect(probe).toContain("invokeProductIpcOverWebsocket");
    expect(probe).toContain("report.invocation.transport = admissionResult.transport");
    expect(probe).toContain("LOCAL_PUBLICATION_TIMEOUT_MS = 2_400_000");
    expect(probe).toContain("lifecycleTelemetry");
    expect(probe).toContain("t_firstTurnEnd");
    expect(probe).toContain("t_retryStart");
    expect(probe).toContain("t_retryEnd");
    expect(probe).toContain("t_outputCollected");
    expect(probe).toContain("t_settled");
    expect(probe).toContain("t_published");
    expect(probe).toContain("firstOutputInvalidation");
    expect(probe).toContain("retryOutputInvalidation");
    expect(probe).toContain("INVALID_OUTPUT_PREVIEW_CHARS = 4_096");
    expect(probe).toContain("outputPreview");
    expect(probe).toContain("outputPreviewTruncated");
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

  it("defines the Lane V manual verdict proof as a confined packaged-app workflow", () => {
    const workflow = source("../../../.github/workflows/review-smoke-proof.yml");
    const orchestrator = source("./review-smoke-proof-orchestrator.mjs");
    const runner = source("./review-smoke-container-runner.mjs");
    const dockerfile = source("../review-smoke-image/Dockerfile");
    const probe = source("../src/sidecar/review-smoke-probe.ts");

    expect(workflow).toContain("workflow_dispatch");
    expect(workflow).toContain("RUN_REVIEW_SMOKE_PROOF");
    expect(workflow).toContain("qwen2.5-coder-7b-instruct-q4_k_m.gguf");
    expect(workflow).toContain("509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c");
    expect(workflow).toContain("ln model-cache/model.gguf review-smoke-payload/model.gguf");
    expect(workflow).not.toContain("cp model-cache/model.gguf review-smoke-payload/model.gguf");
    expect(workflow).toContain("stat -c %i model-cache/model.gguf");
    expect(workflow).toContain("cp apps/desktop/scripts/rev-local-model.mjs review-smoke-payload/");
    expect(workflow).toContain("fixture-introduced-defect");
    expect(workflow).toContain("fixture-valid-change");
    expect(workflow).toContain("probe-kiri-bootstrap.mjs");
    expect(workflow).toContain("review-smoke-proof-orchestrator.mjs");
    expect(workflow).toContain("evidenceImage");
    expect(workflow).toContain("ghcr\\.io/personed/praxis-review-smoke-evidence@sha256:");
    expect(workflow).toContain("opening the evidence PR manually");

    expect(dockerfile).toContain("ubuntu:24.04@sha256:");
    expect(dockerfile).toContain("--mount=type=bind,source=modus.deb");
    expect(dockerfile).toContain("apt-get install");
    expect(dockerfile).toContain("llama-server");
    expect(dockerfile).toContain("xvfb");
    expect(dockerfile).toContain("USER 1000:1000");
    expect(dockerfile).toContain("/opt/modus-provenance.json");
    expect(dockerfile).toContain("MODUS_DOCKERFILE_SHA256");

    expect(orchestrator).toContain('"--network"');
    expect(orchestrator).toContain('"none"');
    expect(orchestrator).toContain('"--read-only"');
    expect(orchestrator).toContain('"--cap-drop"');
    expect(orchestrator).toContain('"ALL"');
    expect(orchestrator).toContain("review-smoke-proof-report.json");
    expect(orchestrator).toContain("packageSha256");
    expect(orchestrator).toContain("modelSha256");
    expect(orchestrator).toContain("derivedImageId");
    expect(orchestrator).toContain("must be digest-pinned");
    expect(orchestrator).toContain("registry-published derivative image pulled by digest");
    expect(orchestrator).toContain("image provenance");
    expect(orchestrator).not.toContain("kiri build inside the proof workflow");
    expect(orchestrator).not.toContain("imageBuildArgs");

    expect(runner).toContain("fixture-introduced-defect");
    expect(runner).toContain("fixture-valid-change");
    expect(runner).toContain('MODUS_REVIEW_SMOKE_PROVIDER: "local"');
    expect(runner).toContain("strict REV-017 verdict evaluation did not pass");
    expect(runner).toContain("scanWorkspaceFiles");
    expect(runner).toContain("captureWorkspaceState");
    expect(runner).toContain("compareWorkspaceStates");
    expect(runner).toContain("workspace-mutation-report.json");
    expect(runner).toContain("phaseAttribution");
    expect(runner).toContain("duringRun");
    expect(runner).toContain("duringVerify");
    expect(runner).toContain("isExemptCodegraphCachePath");
    expect(runner).toContain("exemptFiles");
    expect(runner).toContain("exemptionReport");
    expect(runner).toContain("exact path prefix .codegraph/ only");
    expect(runner).toContain("every other path remains fail-closed");
    expect(runner).toContain("stat-cache-only refreshes");
    expect(runner).toContain("details in ");
    expect(runner).toContain("orphanProcesses");
    expect(runner).toContain("runnerAndAncestorPids");
    expect(runner).toContain("review-smoke-run-report.json");
    expect(runner).toContain("review-smoke-verify-report.json");
    expect(runner).toContain("failed checks:");
    expect(runner).toContain("measurement artifacts");
    expect(runner).toContain("startLocalModelServer");
    expect(runner).toContain("./rev-local-model.mjs");
    expect(runner).toContain("RUN_TIMEOUT_MS = 45 * 60 * 1000");
    expect(runner).toContain("productive local publication timeout is 40 minutes");
    expect(runner).toContain("two generations under corrective retry");
    expect(runner).toContain(
      "outer timeout must exceed that inner productive bound plus boot/snapshot overhead",
    );
    expect(runner).toContain("per-fixture harness bound is 45 minutes");
    expect(runner).toContain("runTimeoutDerivation");
    expect(orchestrator).toContain("PROOF_TIMEOUT_MS = 6_300_000");
    expect(orchestrator).toContain(
      "two sequential fixtures may each use the recalibrated 45 minute per-fixture run timeout",
    );
    expect(orchestrator).toContain("proof container budget is 105 minutes");
    expect(orchestrator).toContain("harness bound, not a product criterion");
    expect(orchestrator).toContain("proofTimeoutDerivation");

    expect(probe).toContain("packaged verdict smoke");
    expect(probe).toContain("strict REV-017 verdict passes in packaged app");
    expect(probe).toContain("ReviewerChildOutputStore");
    expect(probe).toContain("evaluateTierMOutcome");
    expect(probe).toContain("packaged proof run 48937523918");
    expect(probe).toContain("first-turn generation up to about 16.6 minutes");
    expect(probe).toContain("worst-case generation is about 33.2 minutes");
    expect(probe).toContain("probe budget at 2400s");
    expect(probe).toContain("not a product criterion");
    expect(probe).toContain("MODUS_REVIEW_SMOKE_MODEL_ENDPOINT");
  });

  it("defines the Lane V derivative image publish workflow with build-time package provenance", () => {
    const workflow = source("../../../.github/workflows/review-smoke-image-build.yml");
    expect(workflow).toContain("workflow_dispatch");
    expect(workflow).toContain("RUN_REVIEW_SMOKE_IMAGE_PUBLISH");
    expect(workflow).toContain("packages: write");
    expect(workflow).toContain("docker buildx build");
    expect(workflow).toContain("--push");
    expect(workflow).toContain("MODUS_DEB_SHA256");
    expect(workflow).toContain("MODUS_SOURCE_SHA");
    expect(workflow).toContain("MODUS_DOCKERFILE_SHA256");
    expect(workflow).toContain("ghcr.io/personed/praxis-review-smoke-evidence");
    expect(workflow).toContain("Digest-pinned reference");
  });
});
