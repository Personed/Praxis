#!/usr/bin/env node

// REV end-to-end Tier M host orchestrator — builds the derivative REV-003+git
// evidence image inside Kiri (hybrid adjudication: kiri build with fast fail
// when the capability is absent, documented fallback to the registry-built
// image flow) and runs the e2e proof container with the same containment
// flags as the REV-017 Tier M lane.
//
// Usage: node rev-e2e-tier-m-orchestrator.mjs --payload-dir <dir> --evidence-dir <dir> --output <file> --run-id <id> --attempt-id <id>
// Env:   REV017_API_KEY (required, never logged), REV017_PROVIDER, REV017_MODEL_ID, REV017_EFFORT

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const proofTimeoutMs = 1_200_000;
const BASE_PINNED_IMAGE =
  "ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773";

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
  return args;
}

function clip(value, limit = 8000) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text;
}

async function command(executable, args, options = {}) {
  const timeout = options.timeout ?? 30_000;
  try {
    const result = await execFileAsync(executable, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      ...(options.env ? { env: options.env } : {}),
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
    // args never carry secret values: the API key reaches the container only
    // through --env REV017_API_KEY name-only passthrough.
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
  return `${base}-reve2e-${suffix}`.toLowerCase();
}

export function derivedImageTag(runId) {
  const base = runId
    .replace(/[^a-zA-Z0-9_.-]/g, "-")
    .slice(0, 42)
    .toLowerCase();
  return `praxis-rev-e2e-evidence:local-${base}`;
}

/** Builds the `kiri build` argument list for the derivative image. Exported for tests. */
export function imageBuildArgs({ contextDir, tag }) {
  return ["build", "--pull", "--file", join(contextDir, "Dockerfile"), "--tag", tag, contextDir];
}

/** Builds the `kiri container create` argument list. Exported for tests. */
export function containerCreateArgs({ containerName, volumeName, runId, image }) {
  return [
    "container",
    "create",
    "--name",
    containerName,
    "--label",
    `praxis.rev-e2e=${runId}`,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--user",
    "1000:1000",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=512m,mode=1777",
    "--mount",
    `type=volume,source=${volumeName},target=/work`,
    // Name-only passthrough: the value is read from the client environment by
    // the container runtime and never appears in command arguments or reports.
    "--env",
    "REV017_API_KEY",
    "--env",
    `REV017_PROVIDER=${process.env.REV017_PROVIDER ?? "anthropic"}`,
    "--env",
    `REV017_MODEL_ID=${process.env.REV017_MODEL_ID ?? ""}`,
    "--env",
    `REV017_EFFORT=${process.env.REV017_EFFORT ?? "high"}`,
    image,
    "sh",
    "-eu",
    "-c",
    "node /work/rev-e2e-tier-m-bundle.mjs --fixtures /work/fixtures --out /work/out",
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
  const image = derivedImageTag(args.runId);

  if (!process.env.REV017_API_KEY) {
    errors.push({
      kind: "configuration",
      message:
        "REV017_API_KEY is absent on the host — provision the provider credential secret before dispatch",
    });
  }
  if (!existsSync(join(payloadRoot, "rev-e2e-tier-m-bundle.mjs"))) {
    errors.push({ kind: "configuration", message: "payload lacks rev-e2e-tier-m-bundle.mjs" });
  }
  if (!existsSync(join(payloadRoot, "fixtures"))) {
    errors.push({ kind: "configuration", message: "payload lacks fixtures/ directory" });
  }
  const buildContext = join(payloadRoot, "image-context");
  if (!existsSync(join(buildContext, "Dockerfile"))) {
    errors.push({ kind: "configuration", message: "payload lacks image-context/Dockerfile" });
  }

  const report = {
    schemaVersion: 1,
    kind: "rev-e2e-tier-m-orchestrator-report",
    runId: args.runId,
    attemptId: args.attemptId,
    outcome: "blocked",
    baseImage: BASE_PINNED_IMAGE,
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
      network:
        "default egress deliberately allowed for the model provider API — model-in-loop requirement; documented as a scoped relaxation",
    },
    imageDerivation: {
      strategy:
        "kiri build inside the proof workflow from the committed derivative Dockerfile (FROM pinned REV-003 digest + pinned git); fallback if unsupported: registry-built derivative image flow documented in rev017-evaluation-assessment.md",
      baseImage: BASE_PINNED_IMAGE,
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
        [
          "-u",
          user,
          // Preserve the client-side variable by name only: the API key value
          // never enters the args array, recorded reports or process listings.
          "--preserve-env=REV017_API_KEY",
          "env",
          "KIRI_SOCKET=/run/kiri/docker.sock",
          "kiri",
          ...kiriArgs,
        ],
        { timeout },
      ),
    );

  let containerName;
  let helperName;
  let volumeName;
  let containerCreated = false;

  try {
    if (errors.length > 0) throw new Error(errors[0].message);

    // Build the derivative image inside Kiri. Fast fail with a clear error if
    // the build capability is absent — the documented fallback is the
    // registry-built derivative image flow.
    const build = await kiri(imageBuildArgs({ contextDir: buildContext, tag: image }), 600_000);
    if (!build.ok) {
      throw new Error(
        `derivative image kiri build failed (capability may be unsupported — see documented fallback): ${clip(build.stderr, 1000)}`,
      );
    }
    const inspect = await kiri(
      ["image", "inspect", image, "--format", "{{.Id}}|{{.Architecture}}|{{.Os}}"],
      30_000,
    );
    if (!inspect.ok) throw new Error("derived image inspect failed");
    const [imageId, architecture, osName] = inspect.stdout.trim().split("|");
    if (architecture !== "amd64" || osName !== "linux") {
      throw new Error(`unexpected derived image platform ${osName}/${architecture}`);
    }
    report.imageDerivation.derivedImageId = imageId;
    report.imageDerivation.derivedImageTag = image;
    report.imageDerivation.gitVersion = "1:2.39.5-0+deb12u3";

    containerName = resourceName(args.runId, "container");
    helperName = resourceName(args.runId, "helper");
    volumeName = resourceName(args.runId, "volume");

    await kiri(["rm", "-f", containerName], 15_000);
    await kiri(["rm", "-f", helperName], 15_000);
    await kiri(["volume", "rm", volumeName], 15_000);

    const volume = await kiri(
      ["volume", "create", "--label", `praxis.rev-e2e=${args.runId}`, volumeName],
      30_000,
    );
    if (!volume.ok) throw new Error(`evidence volume create failed: ${clip(volume.stderr, 1000)}`);

    // Populate the volume through a helper container: docker-compatible cp into
    // a running container writes through the volume mount, while cp into a
    // created-but-not-started container would land in the container layer and
    // be hidden once the volume mounts at runtime.
    const helperCreate = await kiri(
      [
        "container",
        "create",
        "--name",
        helperName,
        "--label",
        `praxis.rev-e2e=${args.runId}`,
        "--network",
        "none",
        "--user",
        "1000:1000",
        "--mount",
        `type=volume,source=${volumeName},target=/work`,
        image,
        "sh",
        "-c",
        "sleep 120",
      ],
      60_000,
    );
    if (!helperCreate.ok)
      throw new Error(`helper container create failed: ${clip(helperCreate.stderr, 1000)}`);
    const helperStart = await kiri(["start", helperName], 30_000);
    if (!helperStart.ok)
      throw new Error(`helper container start failed: ${clip(helperStart.stderr, 1000)}`);

    const copyIn = await kiri(["cp", `${payloadRoot}/.`, `${helperName}:/work/`], 120_000);
    if (!copyIn.ok)
      throw new Error(`payload copy into volume failed: ${clip(copyIn.stderr, 1000)}`);

    await kiri(["rm", "-f", helperName], 30_000);

    containerCreated = true;
    const create = await kiri(
      containerCreateArgs({ containerName, volumeName, runId: args.runId, image }),
      120_000,
    );
    if (!create.ok) throw new Error(`proof container create failed: ${clip(create.stderr, 1000)}`);

    const start = await kiri(["start", containerName], 30_000);
    if (!start.ok) throw new Error(`proof container start failed: ${clip(start.stderr, 1000)}`);

    const wait = await kiri(["wait", containerName], proofTimeoutMs + 30_000);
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
    const copy = await kiri(["cp", `${containerName}:/work/out/.`, evidenceRoot], 120_000);
    report.evidenceExport = { ok: copy.ok, stderr: clip(copy.stderr, 1000) };
    if (!copy.ok) {
      errors.push({
        kind: "evidence-export",
        message: "evidence copy failed before container removal",
      });
    }

    const reportPath = join(evidenceRoot, "rev-e2e-tier-m-report.json");
    if (copy.ok && existsSync(reportPath)) {
      const inner = JSON.parse(await readFile(reportPath, "utf8"));
      report.innerReport = {
        outcome: inner.outcome,
        model: inner.model,
        proofScope: inner.proofScope,
      };
      report.outcome =
        report.finalContainerState?.exitCode === 0 && inner.outcome?.pass === true
          ? "pass"
          : "failed";
    } else {
      report.outcome = "failed";
      errors.push({ kind: "evidence", message: "inner rev-e2e-tier-m-report.json missing" });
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
