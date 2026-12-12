#!/usr/bin/env node

// Lane V host orchestrator — pulls the digest-pinned Ubuntu packaged-review
// evidence image in Kiri, runs the installed .deb with the pinned local GGUF
// under strict containment, and exports per-fixture verdict evidence through a
// volume. The derivative image is built externally because kiri build is not
// an available capability.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const PROOF_TIMEOUT_MS = 6_300_000;
export const PROOF_TIMEOUT_DERIVATION =
  "harness-only outer bound: two sequential fixtures may each use the recalibrated 45 minute per-fixture run timeout, plus about 15 minutes of measured image/model download and boot overhead, so the proof container budget is 105 minutes. This is a harness bound, not a product criterion; the outer per-fixture timeout must remain greater than the productive 40 minute publication bound plus boot/snapshot overhead.";
const UBUNTU_BASE_IMAGE =
  "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391";

export function parseArgs(argv) {
  const args = { attemptId: "attempt-1" };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error(`invalid argument: ${key}`);
    args[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  for (const required of ["payloadDir", "evidenceDir", "output", "runId"]) {
    if (!args[required])
      throw new Error(
        `missing required --${required.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      );
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(args.runId)) throw new Error("--run-id has unsafe characters");
  if (!/^[a-zA-Z0-9_.-]+$/.test(args.attemptId))
    throw new Error("--attempt-id has unsafe characters");
  if (!args.image?.includes("@sha256:")) {
    throw new Error(
      "--image is required and must be digest-pinned (@sha256:) — mutable tags are not allowed",
    );
  }
  return args;
}

function clip(value, limit = 8000) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text;
}

async function sha256File(path) {
  return await new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function command(executable, args, options = {}) {
  const timeout = options.timeout ?? 30_000;
  try {
    const result = await execFileAsync(executable, args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return {
      executable,
      args,
      ok: true,
      status: 0,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: false,
    };
  } catch (error) {
    return {
      executable,
      args,
      ok: false,
      status: typeof error.code === "number" ? error.code : null,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? String(error),
      timedOut: error.killed === true && error.signal === "SIGTERM",
    };
  }
}

function recordCommand(commands, result) {
  commands.push({
    executable: result.executable,
    args: result.args,
    ok: result.ok,
    status: result.status,
    timedOut: result.timedOut,
    stdout: clip(result.stdout),
    stderr: clip(result.stderr),
  });
  return result;
}

function resourceName(runId, suffix) {
  const base = runId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 42);
  return `${base}-rvsmoke-${suffix}`.toLowerCase();
}

export function containerCreateArgs({ containerName, volumeName, runId, image }) {
  return [
    "container",
    "create",
    "--name",
    containerName,
    "--label",
    `praxis.review-smoke=${runId}`,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--user",
    "1000:1000",
    "--network",
    "none",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=2g,mode=1777",
    "--mount",
    `type=volume,source=${volumeName},target=/work`,
    "--env",
    "FIXTURES_ROOT=/work/fixtures",
    "--env",
    "OUT_DIR=/work/out",
    "--env",
    "REV_MODEL_PATH=/work/model.gguf",
    "--env",
    `REV_MODEL_ID=${process.env.REV_MODEL_ID ?? ""}`,
    "--env",
    `REV_MODEL_REPO=${process.env.REV_MODEL_REPO ?? ""}`,
    "--env",
    `REV_MODEL_FILE=${process.env.REV_MODEL_FILE ?? ""}`,
    "--env",
    `REV_MODEL_SHA256=${process.env.REV_MODEL_SHA256 ?? ""}`,
    image,
    "/usr/lib/Modus/bin/node",
    "/work/review-smoke-container-runner.mjs",
  ];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = resolve(args.output);
  const evidenceRoot = resolve(args.evidenceDir);
  const payloadRoot = resolve(args.payloadDir);
  const commands = [];
  const errors = [];
  const cleanup = [];
  const user = process.env.USER ?? "runner";
  const image = args.image;

  const requiredFiles = [
    join(payloadRoot, "model.gguf"),
    join(payloadRoot, "review-smoke-container-runner.mjs"),
    join(payloadRoot, "rev-local-model.mjs"),
    join(payloadRoot, "fixtures", "fixture-introduced-defect", "fixture.json"),
    join(payloadRoot, "fixtures", "fixture-valid-change", "fixture.json"),
  ];
  for (const path of requiredFiles) {
    if (!existsSync(path)) errors.push({ kind: "configuration", message: `missing ${path}` });
  }

  const report = {
    schemaVersion: 1,
    kind: "packaged-review-smoke-proof-orchestrator-report",
    runId: args.runId,
    attemptId: args.attemptId,
    outcome: "blocked",
    host: {
      platform: process.platform,
      arch: process.arch,
      ci: process.env.CI === "true",
      runnerOs: process.env.RUNNER_OS,
      runnerArch: process.env.RUNNER_ARCH,
    },
    containment: {
      readOnlyRootfs: true,
      capDropAll: true,
      noNewPrivileges: true,
      user: "1000:1000",
      network: "none — the GGUF model is local on loopback inside the container",
      writableEvidenceOutput:
        "/work/out only, pre-created by the root helper and owned by 1000:1000; the remaining /work payload is root-owned",
    },
    imageDerivation: {
      strategy:
        "registry-published derivative image pulled by digest; built externally by review-smoke-image-build.yml from the exact source SHA and workflow-built .deb because kiri build is not an available capability",
      baseImage: UBUNTU_BASE_IMAGE,
      apparmorPostinst:
        "container-scoped build uses a temporary no-op for the AppArmor host-integration hook because an unprivileged image build cannot load host policy; package bytes/dependencies are installed by apt/dpkg and host installation evidence remains Lane P scope",
    },
    harnessTimeouts: {
      proofTimeoutMs: PROOF_TIMEOUT_MS,
      proofTimeoutDerivation: PROOF_TIMEOUT_DERIVATION,
    },
    commands,
    errors,
    cleanup,
    createdAt: new Date().toISOString(),
  };

  const kiri = async (kiriArgs, timeout = 30_000) =>
    recordCommand(
      commands,
      await command(
        "sudo",
        ["-u", user, "env", "KIRI_SOCKET=/run/kiri/docker.sock", "kiri", ...kiriArgs],
        { timeout },
      ),
    );

  let containerName;
  let helperName;
  let volumeName;
  let containerCreated = false;

  try {
    if (errors.length > 0) throw new Error(errors[0].message);
    report.inputs = {
      evidenceImage: image,
      modelSha256: await sha256File(join(payloadRoot, "model.gguf")),
      runnerSha256: await sha256File(join(payloadRoot, "review-smoke-container-runner.mjs")),
      localModelHelperSha256: await sha256File(join(payloadRoot, "rev-local-model.mjs")),
    };
    const expectedModelSha256 = process.env.REV_MODEL_SHA256?.toLowerCase();
    if (!expectedModelSha256 || !/^[0-9a-f]{64}$/.test(expectedModelSha256)) {
      throw new Error("REV_MODEL_SHA256 is required as the pinned lowercase sha256 hex digest");
    }
    for (const requiredModelEnv of ["REV_MODEL_ID", "REV_MODEL_REPO", "REV_MODEL_FILE"]) {
      if (!process.env[requiredModelEnv]) throw new Error(`${requiredModelEnv} is required`);
    }
    if (report.inputs.modelSha256 !== expectedModelSha256) {
      throw new Error("payload model.gguf sha256 does not match the pinned workflow input");
    }

    const pull = await kiri(["pull", image], 1_800_000);
    if (!pull.ok) {
      throw new Error(`review smoke image pull failed: ${clip(pull.stderr, 1600)}`);
    }
    report.imageDerivation.pulledReference = image;
    const inspect = await kiri(
      ["image", "inspect", image, "--format", "{{.Id}}|{{.Architecture}}|{{.Os}}"],
      30_000,
    );
    if (!inspect.ok) throw new Error("review smoke image inspect failed");
    const [imageId, architecture, osName] = inspect.stdout.trim().split("|");
    if (architecture !== "amd64" || osName !== "linux") {
      throw new Error(`unexpected review smoke image platform ${osName}/${architecture}`);
    }
    report.imageDerivation.derivedImageId = imageId;
    report.imageDerivation.derivedImageReference = image;

    containerName = resourceName(args.runId, "container");
    helperName = resourceName(args.runId, "helper");
    volumeName = resourceName(args.runId, "volume");

    await kiri(["rm", "-f", containerName], 15_000);
    await kiri(["rm", "-f", helperName], 15_000);
    await kiri(["volume", "rm", volumeName], 15_000);

    const volume = await kiri(
      ["volume", "create", "--label", `praxis.review-smoke=${args.runId}`, volumeName],
      30_000,
    );
    if (!volume.ok) throw new Error(`evidence volume create failed: ${clip(volume.stderr, 1000)}`);

    const helperCreate = await kiri(
      [
        "container",
        "create",
        "--name",
        helperName,
        "--label",
        `praxis.review-smoke=${args.runId}`,
        "--network",
        "none",
        "--user",
        "0:0",
        "--mount",
        `type=volume,source=${volumeName},target=/work`,
        image,
        "sh",
        "-c",
        "sleep 900",
      ],
      60_000,
    );
    if (!helperCreate.ok)
      throw new Error(`helper container create failed: ${clip(helperCreate.stderr, 1000)}`);
    const helperStart = await kiri(["start", helperName], 30_000);
    if (!helperStart.ok)
      throw new Error(`helper container start failed: ${clip(helperStart.stderr, 1000)}`);

    const provenanceCommand = await kiri(
      ["exec", helperName, "cat", "/opt/modus-provenance.json"],
      30_000,
    );
    if (!provenanceCommand.ok) {
      throw new Error(`image provenance read failed: ${clip(provenanceCommand.stderr, 1000)}`);
    }
    let provenance;
    try {
      provenance = JSON.parse(provenanceCommand.stdout.trim());
    } catch (error) {
      throw new Error(
        `image provenance is not valid JSON: ${error instanceof Error ? error.message : error}`,
      );
    }
    if (
      provenance?.kind !== "packaged-review-smoke-image-provenance" ||
      !/^[0-9a-f]{64}$/.test(provenance.packageSha256 ?? "") ||
      !/^[0-9a-f]{64}$/.test(provenance.dockerfileSha256 ?? "") ||
      !/^[0-9a-f]{40}$/.test(provenance.sourceSha ?? "") ||
      provenance.baseImage !== UBUNTU_BASE_IMAGE
    ) {
      throw new Error("image provenance is missing or does not match the pinned Lane V contract");
    }
    if (process.env.GITHUB_SHA && provenance.sourceSha !== process.env.GITHUB_SHA) {
      throw new Error(
        `image provenance source SHA ${provenance.sourceSha} does not match proof SHA ${process.env.GITHUB_SHA}`,
      );
    }
    report.imageDerivation.provenance = provenance;
    report.inputs.packageSha256 = provenance.packageSha256;
    report.inputs.dockerfileSha256 = provenance.dockerfileSha256;

    const prepare = await kiri(
      ["exec", helperName, "sh", "-c", "mkdir -p /work/fixtures /work/out"],
      30_000,
    );
    if (!prepare.ok) throw new Error(`volume preparation failed: ${clip(prepare.stderr, 1000)}`);
    for (const copyStep of [
      [`${payloadRoot}/model.gguf`, `${helperName}:/work/model.gguf`],
      [`${payloadRoot}/review-smoke-container-runner.mjs`, `${helperName}:/work/`],
      [`${payloadRoot}/rev-local-model.mjs`, `${helperName}:/work/`],
      [`${payloadRoot}/fixtures/.`, `${helperName}:/work/fixtures/`],
    ]) {
      const copied = await kiri(["cp", ...copyStep], 180_000);
      if (!copied.ok) throw new Error(`payload copy failed: ${clip(copied.stderr, 1000)}`);
    }
    const outputPreparation = await kiri(
      ["exec", helperName, "sh", "-c", "chown 1000:1000 /work/out"],
      30_000,
    );
    if (!outputPreparation.ok) {
      throw new Error(
        `evidence output preparation failed: ${clip(outputPreparation.stderr, 1000)}`,
      );
    }
    await kiri(["rm", "-f", helperName], 30_000);

    containerCreated = true;
    const create = await kiri(
      containerCreateArgs({ containerName, volumeName, runId: args.runId, image }),
      120_000,
    );
    if (!create.ok) throw new Error(`proof container create failed: ${clip(create.stderr, 1000)}`);
    const start = await kiri(["start", containerName], 30_000);
    if (!start.ok) throw new Error(`proof container start failed: ${clip(start.stderr, 1000)}`);

    const wait = await kiri(["wait", containerName], PROOF_TIMEOUT_MS + 30_000);
    report.containerWait = { ok: wait.ok, exit: wait.stdout.trim().split(/\r?\n/).at(-1) };
    const state = await kiri(
      ["container", "inspect", "--format", "{{.State.Running}}|{{.State.ExitCode}}", containerName],
      15_000,
    );
    const [running, exitText] = state.stdout.trim().split("|");
    report.finalContainerState = {
      running: running === "true",
      exitCode: Number.parseInt(exitText ?? "", 10),
    };
    const logs = await kiri(["logs", "--tail", "200", containerName], 30_000);
    report.containerLogs = { stdout: clip(logs.stdout), stderr: clip(logs.stderr) };

    await mkdir(evidenceRoot, { recursive: true });
    const copy = await kiri(["cp", `${containerName}:/work/out/.`, evidenceRoot], 180_000);
    report.evidenceExport = { ok: copy.ok, stderr: clip(copy.stderr, 1000) };
    if (!copy.ok) {
      errors.push({
        kind: "evidence-export",
        message: "evidence copy failed before container removal",
      });
    }

    const reportPath = join(evidenceRoot, "review-smoke-proof-report.json");
    if (copy.ok && existsSync(reportPath)) {
      const inner = JSON.parse(await readFile(reportPath, "utf8"));
      report.innerReport = {
        outcome: inner.outcome,
        fixtureOutcome: inner.fixtureOutcome,
        model: inner.model,
        proofScope: inner.proofScope,
      };
      report.outcome =
        wait.ok &&
        report.finalContainerState?.running === false &&
        report.finalContainerState?.exitCode === 0 &&
        inner.outcome === "pass"
          ? "pass"
          : "failed";
    } else {
      report.outcome = "failed";
      errors.push({ kind: "evidence", message: "inner review-smoke-proof-report.json missing" });
    }
    if (report.finalContainerState?.exitCode !== 0) {
      errors.push({
        kind: "proof",
        message: `proof container exit code ${report.finalContainerState?.exitCode}`,
      });
    }
  } catch (error) {
    errors.push({
      kind: "infrastructure",
      message: error instanceof Error ? error.message : String(error),
    });
    report.outcome = report.outcome === "pass" ? report.outcome : "failed";
  } finally {
    if (containerCreated && containerName) {
      const removeContainer = await kiri(["rm", "-f", containerName], 30_000);
      cleanup.push({ resource: "container", ok: removeContainer.ok });
    }
    if (helperName) {
      const removeHelper = await kiri(["rm", "-f", helperName], 30_000);
      cleanup.push({ resource: "helper", ok: removeHelper.ok });
    }
    if (volumeName) {
      const removeVolume = await kiri(["volume", "rm", volumeName], 30_000);
      cleanup.push({ resource: "volume", ok: removeVolume.ok });
    }
    const removeImage = await kiri(["image", "rm", "-f", image], 30_000);
    cleanup.push({ resource: "derived-image", ok: removeImage.ok });
  }

  await mkdir(resolve(outputPath, ".."), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ outcome: report.outcome, errors: errors.length }));
  if (report.outcome !== "pass") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
