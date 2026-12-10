import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RUN_PHASE_TIMEOUT_MS,
  runFixtureQa,
  parseE2eArgs as runnerParseArgs,
} from "./rev-e2e-harness.mjs";
import {
  containerCreateArgs,
  derivedImageTag,
  imageBuildArgs,
  PROOF_TIMEOUT_MS,
  parseArgs,
} from "./rev-e2e-tier-m-orchestrator.mjs";
import { revE2eTierMOutcome } from "./rev-tier-m-report.mjs";

const workflow = readFileSync(
  join(import.meta.dirname, "../../../.github/workflows/rev-e2e-proof.yml"),
  "utf8",
);
const dockerfile = readFileSync(join(import.meta.dirname, "../rev-e2e-image/Dockerfile"), "utf8");

describe("rev-e2e orchestrator parseArgs", () => {
  it("parses required arguments", () => {
    const args = parseArgs([
      "--payload-dir",
      "payload",
      "--evidence-dir",
      "evidence",
      "--output",
      "out.json",
      "--run-id",
      "gh-1",
    ]);
    expect(args.payloadDir).toBe("payload");
    expect(args.attemptId).toBe("attempt-1");
  });

  it("fails closed on missing required arguments", () => {
    assert.throws(() => parseArgs(["--payload-dir", "x"]), /missing required/);
  });

  it("rejects unsafe run ids", () => {
    assert.throws(
      () =>
        parseArgs([
          "--payload-dir",
          "p",
          "--evidence-dir",
          "e",
          "--output",
          "o",
          "--run-id",
          "bad;rm",
        ]),
      /unsafe/,
    );
  });

  it("uses a CPU-realistic proof timeout and reports non-clean waits explicitly", () => {
    const source = readFileSync(
      join(import.meta.dirname, "rev-e2e-tier-m-orchestrator.mjs"),
      "utf8",
    );
    expect(PROOF_TIMEOUT_MS).toBe(3_600_000);
    expect(source).toContain("proof container wait did not complete cleanly");
    expect(source).toContain("container still running");
    expect(source).toContain("report.finalContainerState?.running === false");
  });

  it("persists evidence through /work/out prepared for user 1000", () => {
    const source = readFileSync(
      join(import.meta.dirname, "rev-e2e-tier-m-orchestrator.mjs"),
      "utf8",
    );
    expect(source).toContain("--out /work/out");
    expect(source).not.toContain("--out /tmp/out");
    expect(source).toContain('"0:0"');
    expect(source).toContain("mkdir -p /work/out && chown 1000:1000 /work/out");
    expect(source).toContain("${containerName}:/work/out/.");
  });
});

describe("rev-e2e container containment", () => {
  const args = containerCreateArgs({
    containerName: "c",
    volumeName: "v",
    runId: "r",
    image: "img",
  });

  it("keeps the REV-017 containment flags", () => {
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop");
    expect(args).toContain("no-new-privileges:true");
    expect(args).toContain("1000:1000");
  });

  it("carries no API keys and runs with --network none", () => {
    expect(JSON.stringify(args)).not.toContain("REV017_API_KEY");
    expect(args.join(" ")).toContain("--network none");
    expect(args.join(" ")).toContain("REV_MODEL_ID=");
  });

  it("runs the e2e bundle inside the container", () => {
    expect(args.join(" ")).toContain("rev-e2e-tier-m-bundle.mjs");
  });
});

describe("rev-e2e derivative image build", () => {
  it("builds from the committed Dockerfile context", () => {
    const build = imageBuildArgs({ contextDir: "/ctx", tag: "img:tag" });
    expect(build[0]).toBe("build");
    expect(build).toContain("/ctx/Dockerfile");
    expect(build).toContain("img:tag");
  });

  it("derives a per-run local tag with safe characters", () => {
    expect(derivedImageTag("gh-123-test")).toBe("praxis-rev-e2e-evidence:local-gh-123-test");
    expect(derivedImageTag("bad;chars here")).not.toMatch(/[; ]/);
  });

  it("Dockerfile derives from the exact pinned REV-003 digest", () => {
    expect(dockerfile).toContain(
      "FROM ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
    );
  });

  it("Dockerfile pins the bookworm git package", () => {
    expect(dockerfile).toContain("git=1:2.39.5-0+deb12u3");
    expect(dockerfile).toContain("snapshot.debian.org/archive/debian/20261208T203211Z");
  });

  it("Dockerfile disables the apt freshness check scoped to the pinned snapshot", () => {
    expect(dockerfile).toContain("Acquire::Check-Valid-Until");
    expect(dockerfile).toContain("apt.conf.d/90snapshot-pin");
  });

  it("Dockerfile drops back to the unprivileged user", () => {
    expect(
      dockerfile
        .trim()
        .split("\n")
        .some((line) => line === "USER 1000:1000"),
    ).toBe(true);
  });
});

describe("rev-e2e workflow", () => {
  it("is dispatch-only with exact authorization", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("inputs.authorization == 'RUN_REV_E2E_PROOF'");
    expect(workflow).not.toMatch(/^ {2}push:/m);
    expect(workflow).not.toMatch(/^ {2}pull_request/m);
  });

  it("bundles the runner with the production electron-shim alias", () => {
    expect(workflow).toContain("--alias:electron=./apps/desktop/src/sidecar/electron-shim.ts");
  });

  it("copies the derivative Dockerfile into the payload image context", () => {
    expect(workflow).toContain("rev-e2e-image/Dockerfile rev-e2e-payload/image-context/Dockerfile");
  });

  it("validates the bundle with --check before dispatching", () => {
    expect(workflow).toContain("node rev-e2e-payload/rev-e2e-tier-m-bundle.mjs --check");
  });

  it("requires no secrets and verifies the pinned model sha256 fail-closed", () => {
    expect(workflow).not.toContain("secrets.ANTHROPIC_API_KEY");
    expect(workflow).not.toContain("REV017_API_KEY");
    expect(workflow).toContain("sha256sum -c -");
    expect(workflow).toContain("inputs.modelSha256");
  });

  it("publishes evidence through an automation branch, never direct to main", () => {
    expect(workflow).toContain("automation/rev-e2e-evidence-");
    expect(workflow).toContain("gh pr create");
    expect(workflow).not.toContain("git push origin main");
  });

  it("includes the REV-002 kiri bootstrap probe", () => {
    expect(workflow).toContain("probe-kiri-bootstrap.mjs");
  });
});

describe("rev-e2e registry-published image input", () => {
  it("workflow exposes the evidenceImage input and forwards it digest-only", () => {
    expect(workflow).toContain("evidenceImage:");
    expect(workflow).toContain('IMAGE_ARG="--image ${{ inputs.evidenceImage }}"');
  });

  it("fails closed when --image is not digest-pinned", async () => {
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync(
      process.execPath,
      [
        new URL("./rev-e2e-tier-m-orchestrator.mjs", import.meta.url).pathname,
        "--payload-dir",
        "/nonexistent",
        "--evidence-dir",
        "/nonexistent",
        "--output",
        "/tmp/unused-report.json",
        "--run-id",
        "test",
        "--image",
        "ghcr.io/personed/praxis-rev-evidence:mutable-tag",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("digest-pinned");
  });
});

describe("rev-e2e incremental reporting", () => {
  it("partial e2e progress is never reported as pass", () => {
    const outcome = revE2eTierMOutcome([{ status: "evaluated", pass: true }], {
      complete: false,
      expectedFixtureCount: 3,
    });
    expect(outcome.pass).toBe(false);
    expect(outcome.evaluatedCount).toBe(1);
  });

  it("contract failure is counted as fixture evidence and fails the aggregate honestly", () => {
    const outcome = revE2eTierMOutcome(
      [{ status: "evaluated", pass: true }, { status: "contract_failed" }],
      { complete: true, expectedFixtureCount: 2 },
    );
    expect(outcome.contractFailedCount).toBe(1);
    expect(outcome.pass).toBe(false);
  });
});

describe("rev-e2e runner mechanics", () => {
  it("parses --check as a boolean flag", () => {
    expect(runnerParseArgs(["--check"]).check).toBe(true);
  });

  it("parses phase arguments", () => {
    const args = runnerParseArgs(["--phase", "verify", "--state-path", "/tmp/s.json"]);
    expect(args.phase).toBe("verify");
    expect(args.statePath).toBe("/tmp/s.json");
  });

  it("runFixtureQa classifies pass/fail from real execution", () => {
    const facts = runFixtureQa(
      join(
        import.meta.dirname,
        "../../../docs/super-reviewer/fixtures/rev017/fixture-introduced-defect",
      ),
    );
    expect(facts.baseline.outcome).toBe("pass");
    expect(facts.candidate.outcome).toBe("fail");
  });

  it("allows enough time for a corrective model retry within one fixture", () => {
    expect(RUN_PHASE_TIMEOUT_MS).toBe(900_000);
  });

  it("keeps terminal fixture failures as evidence instead of aborting the aggregate", () => {
    const source = readFileSync(join(import.meta.dirname, "rev-e2e-tier-m-runner.mjs"), "utf8");
    expect(source).toContain('runState.result?.status === "contract_failed"');
    expect(source).toContain('runState.result?.status === "infrastructure_failed"');
    expect(source).toContain("REVIEWER_CONTRACT_RETRY_SUFFIX");
    expect(source).toContain("writeJsonAtomic(reportPath, report)");
    expect(source).toContain("scope: execution.scope");
    expect(source).toContain("objectiveEchoValidation");
    expect(source).toContain("defectKindContract");
    expect(source).toContain("findingEvidenceContract");
    expect(source).toContain("server = await startLocalModelServer");
    expect(source).toContain("server?.stop()");
  });
});

describe("rev local model wiring", () => {
  it("builds llama-server args for loopback serving", async () => {
    const { llamaServerArgs } = await import("./rev-local-model.mjs");
    const args = llamaServerArgs({ modelPath: "/work/model.gguf" });
    expect(args).toContain("--model");
    expect(args).toContain("/work/model.gguf");
    expect(args).toContain("127.0.0.1");
    expect(args).toContain("--temp");
    expect(args[args.indexOf("--ctx-size") + 1]).toBe("16384");
    expect(args[args.indexOf("--parallel") + 1]).toBe("1");
    expect(args).not.toContain("0.0.0.0");
    expect(args).not.toContain("--log-disable");
  });

  it("local model config requires the logical model id", async () => {
    const { localModelConfig } = await import("./rev-local-model.mjs");
    expect(() => localModelConfig({})).toThrow("REV_MODEL_ID");
    const config = localModelConfig({ REV_MODEL_ID: "test-model" });
    expect(config.modelId).toBe("test-model");
    expect(config.modelPath).toBe("/work/model.gguf");
    expect(config.serverBin).toBe("/opt/llama/bin/llama-server");
  });

  it("registers an openai-completions provider with zero cost", async () => {
    const { registerLocalProvider, LOCAL_PROVIDER } = await import("./rev-local-model.mjs");
    const registered = [];
    const fakeRegistry = {
      registerProvider(name, config) {
        registered.push({ name, config });
      },
      find(provider, id) {
        const hit = registered.find(
          (entry) =>
            entry.name === provider && entry.config.models.some((model) => model.id === id),
        );
        return hit ? { provider, id } : undefined;
      },
    };
    const model = registerLocalProvider(fakeRegistry, { modelId: "m" });
    expect(model.provider).toBe(LOCAL_PROVIDER);
    const { config } = registered[0];
    expect(config.api).toBe("openai-completions");
    expect(config.baseUrl).toContain("127.0.0.1");
    expect(config.models[0].reasoning).toBe(false);
    expect(config.models[0].cost.input).toBe(0);
    expect(config.models[0].contextWindow).toBe(16384);
  });

  it("stopChildProcess reports kill failure without throwing", async () => {
    const { stopChildProcess } = await import("./rev-local-model.mjs");
    const cleanup = stopChildProcess({
      exitCode: null,
      kill() {
        throw new Error("kill EACCES");
      },
    });
    expect(cleanup).toMatchObject({ attempted: true, ok: false, error: "kill EACCES" });
  });

  it("stopChildProcess does not signal an already exited server", async () => {
    const { stopChildProcess } = await import("./rev-local-model.mjs");
    let called = false;
    const cleanup = stopChildProcess({
      exitCode: 0,
      kill() {
        called = true;
        return true;
      },
    });
    expect(called).toBe(false);
    expect(cleanup).toMatchObject({ attempted: false, ok: true, reason: "already-exited" });
  });
});
