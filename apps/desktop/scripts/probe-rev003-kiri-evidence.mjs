#!/usr/bin/env node

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { validateRev003EvidenceManifest } from "./validate-rev003-evidence.mjs";

const execFileAsync = promisify(execFile);
const profilePath = new URL(
  "../../../docs/super-reviewer/rev003-evidence-profile.json",
  import.meta.url,
);
const proofTimeoutMs = 600_000;
const containerCreateTimeoutMs = 180_000;

export function parseArgs(argv) {
  const args = {
    output: "kiri-rev003-linux-x64.json",
    evidenceDir: "rev003-evidence",
    attemptId: "attempt-1",
    expectArch: "x86_64",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error(`invalid argument: ${key}`);
    args[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  if (!args.runId) throw new Error("missing required --run-id");
  if (!/^[a-zA-Z0-9_.-]+$/.test(args.runId)) throw new Error("--run-id has unsafe characters");
  if (!/^[a-zA-Z0-9_.-]+$/.test(args.attemptId))
    throw new Error("--attempt-id has unsafe characters");
  if (!["none", "encoding-warmup"].includes(args.experiment ?? "none"))
    throw new Error("--experiment must be none or encoding-warmup");
  return args;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function clip(value, limit = 8000) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text;
}

export async function command(executable, args, timeout = 30_000) {
  try {
    const result = await execFileAsync(executable, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return {
      executable,
      args,
      ok: true,
      status: 0,
      stdout: result.stdout,
      stderr: result.stderr,
      timeoutMs: timeout,
      timedOut: false,
      killed: false,
      signal: null,
    };
  } catch (error) {
    return {
      executable,
      args,
      ok: false,
      status: typeof error.code === "number" ? error.code : null,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? String(error),
      timeoutMs: timeout,
      timedOut: error.killed === true && error.signal === "SIGTERM",
      killed: error.killed === true,
      signal: typeof error.signal === "string" ? error.signal : null,
    };
  }
}

function recordCommand(commands, result) {
  commands.push({
    executable: result.executable,
    args: result.args,
    ok: result.ok,
    status: result.status,
    timeoutMs: result.timeoutMs,
    timedOut: result.timedOut,
    killed: result.killed,
    signal: result.signal,
    stdout: clip(result.stdout),
    stderr: clip(result.stderr),
  });
  return result;
}

async function kiriCommand(user, commands, args, timeout = 30_000) {
  return recordCommand(
    commands,
    await command(
      "sudo",
      ["-u", user, "env", "KIRI_SOCKET=/run/kiri/docker.sock", "kiri", ...args],
      timeout,
    ),
  );
}

export function parseContainerState(stdout) {
  const [running, exit] = stdout.trim().split("|");
  if (running !== "true" && running !== "false") return null;
  if (!/^\d+$/.test(exit ?? "")) return null;
  const exitCode = Number.parseInt(exit, 10);
  if (!Number.isSafeInteger(exitCode) || exitCode < 0 || exitCode > 255) return null;
  return { running: running === "true", exitCode };
}

function resourceName(runId, suffix) {
  const base = runId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 42);
  return `${base}-rev003-${suffix}`.toLowerCase();
}

export function runnerShellCommand({
  runId,
  attemptId,
  imageDigest,
  kiriVersion,
  experiment = "none",
}) {
  const runner = [
    "node /opt/persona/rev003-runner.mjs",
    "--output /evidence",
    `--run-id ${shellQuote(runId)}`,
    `--attempt-id ${shellQuote(attemptId)}`,
    `--image-digest ${shellQuote(imageDigest)}`,
    `--kiri-version ${shellQuote(kiriVersion)}`,
    "--network-policy none",
  ].join(" ");
  const proof = `${runner} && node /opt/persona/validate-rev003-evidence.mjs /evidence/manifest.json --root /evidence`;
  if (experiment !== "encoding-warmup") return proof;
  const warmupSession = `${runId}-${attemptId}-encoding-warmup`.replace(/[^a-zA-Z0-9_.-]/g, "-");
  const agent = "/opt/persona/node_modules/.bin/agent-browser";
  const warmup = [
    `${agent} open --headed --session ${warmupSession}`,
    `${agent} record start /tmp/rev003-encoding-warmup.webm about:blank --cursor --fps 30 --session ${warmupSession}`,
    `${agent} wait 2000 --session ${warmupSession}`,
    `${agent} record stop --session ${warmupSession}`,
    `${agent} close --session ${warmupSession}`,
  ].join(" && ");
  return `${warmup} && ${proof}`;
}

async function sha256File(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function artifactInventory(root) {
  const output = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile()) {
        const details = await stat(fullPath);
        output.push({
          path: relative(root, fullPath),
          bytes: details.size,
          sha256: await sha256File(fullPath),
        });
      }
    }
  }
  if (existsSync(root)) await walk(root);
  output.sort((left, right) => left.path.localeCompare(right.path));
  return output;
}

function loadEvidenceImageSelection(profile) {
  const image = profile?.praxisEvidenceImage;
  if (!image?.ociImageReference || !image?.ociImageDigest)
    throw new Error("REV-003 profile lacks a pinned OCI image reference/digest");
  const expected = `${image.ociImageRepository}@${image.ociImageDigest}`;
  if (image.ociImageReference !== expected)
    throw new Error("REV-003 profile OCI reference does not pin its selected digest");
  if (image.user !== "1000:1000" || image.evidenceOutput !== "/evidence")
    throw new Error("REV-003 profile does not match the pinned isolation contract");
  return image;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = resolve(args.output);
  const evidenceRoot = resolve(args.evidenceDir);
  const commands = [];
  const errors = [];
  const cleanup = [];
  const user = process.env.USER ?? "runner";
  const report = {
    schemaVersion: 1,
    runId: args.runId,
    attemptId: args.attemptId,
    outcome: "blocked",
    verificationScope: `${process.platform === "darwin" ? "macos" : process.platform}-${args.expectArch}-kiri-browser-media-execution${args.experiment === "encoding-warmup" ? "-with-encoding-warmup-diagnostic" : ""}; RuntimeManager productive READY, REV-003 homologation and broader cross-platform support are not claimed`,
    host: {
      platform: process.platform,
      arch: process.arch,
      ci: process.env.CI === "true",
      runnerOs: process.env.RUNNER_OS,
      runnerArch: process.env.RUNNER_ARCH,
    },
    capabilities: {
      imagePull: false,
      imageDigestPinned: false,
      containerCreate: false,
      containerStart: false,
      proofExitObserved: false,
      evidenceExportBeforeRemoval: false,
      hostValidation: false,
      browserMediaProof: false,
      cleanup: false,
    },
    diagnosticExperiment: {
      name: args.experiment ?? "none",
      variantOrder: ["baseline", "defective"],
      warmupBeforeBaseline: args.experiment === "encoding-warmup",
      note:
        args.experiment === "encoding-warmup"
          ? "diagnostic encoder warmup runs before the proof and makes this run non-equivalent to the standard Linux profile"
          : "standard variant order without a diagnostic warmup",
    },
    requestedEvidenceContainerIsolation: {
      network: "none",
      readOnlyRootFilesystem: true,
      capDrop: ["ALL"],
      securityOpt: ["no-new-privileges:true"],
      user: "1000:1000",
      tmpfs: ["/tmp:rw,nosuid,nodev,size=128m,mode=1777"],
      evidenceMount: "type=volume,source=<run-volume>,target=/evidence",
      containerCreateTimeoutMs,
    },
    commands,
    cleanup,
    errors,
  };

  let containerName = null;
  let volumeName = null;
  let containerCreated = false;
  let exportAttempted = false;
  let exportOk = false;
  let observedExit = null;
  let waitExit = null;
  let terminalStateObserved = false;
  let hostValidation = null;

  async function kiri(argsForKiri, timeout = 30_000) {
    if (process.platform === "darwin") {
      return recordCommand(commands, await command(args.kiriPath, argsForKiri, timeout));
    }
    return kiriCommand(user, commands, argsForKiri, timeout);
  }

  try {
    if (process.platform !== "linux" && process.platform !== "darwin")
      throw new Error(
        "REV-003 Kiri evidence harness currently runs only on Linux and macOS runners",
      );
    if (process.platform === "darwin") {
      if (!args.kiriPath) throw new Error("missing required --kiri-path on macOS runners");
      if (!existsSync(args.kiriPath))
        throw new Error(`macOS Kiri CLI does not exist at ${args.kiriPath}`);
    }

    const profile = JSON.parse(await readFile(profilePath, "utf8"));
    const image = loadEvidenceImageSelection(profile);
    report.image = {
      reference: image.ociImageReference,
      digest: image.ociImageDigest,
      agentBrowser: image.agentBrowser,
      user: image.user,
    };

    const version = await kiri(["--version"], 10_000);
    if (!version.ok) throw new Error(`kiri --version failed: ${version.stderr || version.stdout}`);
    const kiriVersion = version.stdout.trim().replace(/^kiri\s+/i, "");
    if (!kiriVersion) throw new Error("kiri --version did not expose a version");
    report.kiriVersion = kiriVersion;

    const pull = await kiri(["pull", image.ociImageReference], 300_000);
    if (!pull.ok) throw new Error(`evidence image pull failed: ${pull.stderr || pull.stdout}`);
    report.capabilities.imagePull = true;

    const inspect = await kiri(
      [
        "image",
        "inspect",
        image.ociImageReference,
        "--format",
        "{{json .RepoDigests}}|{{.Id}}|{{.Architecture}}|{{.Os}}",
      ],
      30_000,
    );
    if (!inspect.ok) throw new Error(`evidence image inspect failed: ${inspect.stderr}`);
    const [digestsText, imageId, architecture, osName] = inspect.stdout.trim().split("|");
    const repoDigests = JSON.parse(digestsText);
    const expectedArchitecture = args.expectArch === "x86_64" ? "amd64" : args.expectArch;
    if (!Array.isArray(repoDigests) || !repoDigests.includes(image.ociImageReference))
      throw new Error("pulled image RepoDigests do not include the exact pinned reference");
    if (architecture !== expectedArchitecture || osName !== "linux")
      throw new Error(`unexpected evidence image platform ${osName}/${architecture}`);
    report.imageInspection = {
      repoDigests,
      imageId,
      architecture,
      os: osName,
    };
    report.capabilities.imageDigestPinned = true;

    containerName = resourceName(args.runId, "container");
    volumeName = resourceName(args.runId, "volume");
    report.requestedEvidenceContainerIsolation.evidenceMount = `type=volume,source=${volumeName},target=/evidence`;

    await kiri(["rm", "-f", containerName], 15_000);
    await kiri(["volume", "rm", volumeName], 15_000);

    const volume = await kiri(
      ["volume", "create", "--label", `praxis.rev003=${args.runId}`, volumeName],
      30_000,
    );
    if (!volume.ok) throw new Error(`evidence volume create failed: ${volume.stderr}`);

    containerCreated = true;
    const create = await kiri(
      [
        "container",
        "create",
        "--name",
        containerName,
        "--label",
        `praxis.rev003=${args.runId}`,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--user",
        "1000:1000",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
        "--mount",
        `type=volume,source=${volumeName},target=/evidence`,
        image.ociImageReference,
        "sh",
        "-eu",
        "-c",
        runnerShellCommand({
          runId: args.runId,
          attemptId: args.attemptId,
          imageDigest: image.ociImageDigest,
          kiriVersion,
          experiment: args.experiment ?? "none",
        }),
      ],
      containerCreateTimeoutMs,
    );
    if (!create.ok)
      throw new Error(
        `evidence container create failed: ${create.stderr || `empty stderr (status=${create.status}, signal=${create.signal}, timedOut=${create.timedOut})`}`,
      );
    report.capabilities.containerCreate = true;

    const start = await kiri(["start", containerName], 30_000);
    if (!start.ok) throw new Error(`evidence container start failed: ${start.stderr}`);
    report.capabilities.containerStart = true;

    const wait = await kiri(["wait", containerName], proofTimeoutMs + 30_000);
    if (wait.ok) {
      const waitText = wait.stdout.trim().split(/\r?\n/).at(-1) ?? "";
      const parsedWaitExit = /^\d+$/.test(waitText) ? Number.parseInt(waitText, 10) : Number.NaN;
      if (!Number.isSafeInteger(parsedWaitExit) || parsedWaitExit < 0 || parsedWaitExit > 255) {
        errors.push({ kind: "observability", message: "kiri wait did not expose a numeric exit" });
      } else {
        waitExit = parsedWaitExit;
      }
    } else {
      errors.push({
        kind: "observability",
        message: `kiri wait failed or timed out: ${clip(wait.stderr || wait.stdout, 1000)}`,
      });
    }

    const state = await kiri(
      ["container", "inspect", "--format", "{{.State.Running}}|{{.State.ExitCode}}", containerName],
      15_000,
    );
    const parsedState = state.ok ? parseContainerState(state.stdout) : null;
    if (parsedState) {
      report.finalContainerState = parsedState;
      terminalStateObserved = !parsedState.running;
      if (terminalStateObserved && waitExit === null) {
        observedExit = parsedState.exitCode;
        report.capabilities.proofExitObserved = true;
      } else if (terminalStateObserved && waitExit === parsedState.exitCode) {
        observedExit = waitExit;
        report.capabilities.proofExitObserved = true;
      } else if (terminalStateObserved) {
        errors.push({
          kind: "observability",
          message: `container exit observations disagree: wait=${waitExit} inspect=${parsedState.exitCode}`,
        });
      } else if (waitExit !== null) {
        errors.push({
          kind: "observability",
          message: "kiri wait reported an exit while inspect still reports the container running",
        });
      }
    } else {
      errors.push({
        kind: "observability",
        message: `container state could not be observed: ${clip(state.stderr || state.stdout, 1000)}`,
      });
    }

    const logs = await kiri(["logs", "--tail", "200", containerName], 30_000);
    report.containerLogs = {
      ok: logs.ok,
      stdout: clip(logs.stdout),
      stderr: clip(logs.stderr),
    };

    exportAttempted = true;
    await mkdir(evidenceRoot, { recursive: true });
    const copy = await kiri(["cp", `${containerName}:/evidence/.`, evidenceRoot], 120_000);
    exportOk = copy.ok && terminalStateObserved;
    report.capabilities.evidenceExportBeforeRemoval = exportOk;
    if (!copy.ok)
      errors.push({
        kind: "evidence-export",
        message: `evidence copy failed before container removal: ${clip(copy.stderr || copy.stdout, 1000)}`,
      });
    else if (!terminalStateObserved)
      errors.push({
        kind: "evidence-export",
        message: "evidence was copied without proof that the container reached a terminal state",
      });

    const manifestPath = join(evidenceRoot, "manifest.json");
    if (exportOk && existsSync(manifestPath)) {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      hostValidation = validateRev003EvidenceManifest(manifest, { artifactRoot: evidenceRoot });
      report.hostValidation = hostValidation;
      await writeFile(
        join(evidenceRoot, "host-validation.json"),
        `${JSON.stringify(hostValidation, null, 2)}\n`,
      );
      report.capabilities.hostValidation = hostValidation.valid;
    } else if (exportOk) {
      hostValidation = { valid: false, errors: ["exported evidence lacks manifest.json"] };
      report.hostValidation = hostValidation;
    }
  } catch (error) {
    errors.push({
      kind: "infrastructure",
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (containerCreated && containerName) {
      const removeContainer = await kiri(["rm", "-f", containerName], 30_000);
      cleanup.push({
        resource: "container",
        ok: removeContainer.ok,
        timeoutMs: removeContainer.timeoutMs,
        timedOut: removeContainer.timedOut,
        killed: removeContainer.killed,
        signal: removeContainer.signal,
        stdout: clip(removeContainer.stdout, 1000),
        stderr: clip(removeContainer.stderr, 1000),
      });
    }
    if (volumeName) {
      const removeVolume = await kiri(["volume", "rm", volumeName], 30_000);
      cleanup.push({
        resource: "volume",
        ok: removeVolume.ok,
        timeoutMs: removeVolume.timeoutMs,
        timedOut: removeVolume.timedOut,
        killed: removeVolume.killed,
        signal: removeVolume.signal,
        stdout: clip(removeVolume.stdout, 1000),
        stderr: clip(removeVolume.stderr, 1000),
      });
    }
    report.capabilities.cleanup =
      cleanup.length > 0 &&
      cleanup.every((entry) => entry.ok) &&
      !report.finalContainerState?.running;
    report.exportedArtifacts = await artifactInventory(evidenceRoot).catch(() => []);
    report.execution = {
      containerName,
      volumeName,
      exitCode: observedExit,
      waitExit,
      terminalStateObserved,
      exportAttempted,
      exportOk,
    };

    const proofObserved = report.capabilities.proofExitObserved && observedExit !== null;
    if (
      proofObserved &&
      observedExit === 0 &&
      exportOk &&
      hostValidation?.valid === true &&
      report.capabilities.cleanup
    ) {
      report.outcome = "rev003-browser-media-pass";
      report.capabilities.browserMediaProof = true;
    } else if (proofObserved || exportOk || hostValidation) {
      report.outcome = "rev003-browser-media-fail";
    } else {
      report.outcome = "blocked";
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  }

  if (report.outcome !== "rev003-browser-media-pass") {
    console.error(JSON.stringify({ outcome: report.outcome, errors: report.errors }, null, 2));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ outcome: report.outcome, evidenceDir: evidenceRoot }, null, 2));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(async (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
