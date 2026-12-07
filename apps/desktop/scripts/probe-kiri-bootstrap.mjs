#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "../../..");
const matrixPath = join(repoRoot, "docs/super-reviewer/kiri-windows-v031-probe-matrix.json");
const alpineDigest = "sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f";
const alpineReference = `alpine@${alpineDigest}`;

function usage() {
  return [
    "usage: node apps/desktop/scripts/probe-kiri-bootstrap.mjs [options]",
    "  --output PATH       write JSON evidence report (required)",
    "  --kiri-path PATH    use an installed kiri CLI instead of package install",
    "  --run-id ID         stable identifier for labels and report (default generated)",
    "  --image REF         image used by the smoke container (default pinned alpine digest)",
    "  --expect-arch ARCH  fail closed when the host architecture differs",
  ].join("\n");
}

export function hostArchitecture(value = process.arch) {
  if (value === "x64") return "x86_64";
  if (value === "arm64") return "aarch64";
  return value;
}

export function platformKey(platform = process.platform) {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  throw new Error(`unsupported platform: ${platform}`);
}

export function selectArtifact(matrix, platform, arch, packageManager) {
  const wanted = platform === "linux" ? `linux-${packageManager}` : platform;
  const artifact = matrix.artifacts.find((item) => item.platform === wanted && item.arch === arch);
  if (!artifact) throw new Error(`no pinned Kiri artifact for ${wanted}/${arch}`);
  return artifact;
}

function clip(value, limit = 4000) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…<truncated>` : text;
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

function parseArgs(argv) {
  const args = { runId: `rev002-${Date.now()}`, image: alpineReference };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key.startsWith("--") || !value || value.startsWith("--")) throw new Error(usage());
    args[key.slice(2).replaceAll(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  if (!args.output) throw new Error(usage());
  return args;
}

async function command(commandName, args, options = {}) {
  const started = Date.now();
  try {
    const result = await execFileAsync(commandName, args, {
      timeout: options.timeout ?? 30_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: options.env,
      shell: false,
    });
    return {
      command: commandName,
      args,
      ok: true,
      status: 0,
      durationMs: Date.now() - started,
      stdout: clip(result.stdout),
      stderr: clip(result.stderr),
    };
  } catch (error) {
    return {
      command: commandName,
      args,
      ok: false,
      status: typeof error.code === "number" ? error.code : null,
      durationMs: Date.now() - started,
      stdout: clip(error.stdout),
      stderr: clip(error.stderr),
      error: clip(error.message),
    };
  }
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function recordProbeCommand(commands, pending) {
  const result = await pending;
  commands.push(result);
  return result;
}

export function parseWindowsPackageSignature(result) {
  if (result.ok) {
    try {
      const signature = JSON.parse(result.stdout);
      if (
        typeof signature?.status === "string" &&
        signature.status.trim() &&
        (typeof signature.signer === "string" || signature.signer === null)
      ) {
        return { status: signature.status.trim(), signer: signature.signer };
      }
    } catch {
      // The command journal carries the raw diagnostic when no signature was observed.
    }
  }
  return { status: "unknown", signer: null };
}

export function findDmgMountPoint(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.split("\t").at(-1)?.trimEnd())
    .findLast((field) => field?.startsWith("/Volumes/"));
}

export function windowsFirstRunRequired(result) {
  return result?.ok === false && /Kiri isn't set up yet[.].*Start menu/i.test(result.stderr ?? "");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const output = resolve(args.output);
  const matrix = JSON.parse(await readFile(matrixPath, "utf8"));
  const platform = platformKey();
  const arch = hostArchitecture();
  const report = {
    schemaVersion: 1,
    runId: args.runId,
    outcome: "failed",
    verificationScope: "container-runtime-only; browser and REV-003 media evidence not executed",
    blockerClass: null,
    host: {
      platform,
      nodePlatform: process.platform,
      arch,
      osType: os.type(),
      osRelease: os.release(),
      osVersion: typeof os.version === "function" ? os.version() : null,
      ci: process.env.CI === "true",
      runnerOs: process.env.RUNNER_OS ?? null,
      runnerArch: process.env.RUNNER_ARCH ?? null,
      runnerName: process.env.RUNNER_NAME ?? null,
    },
    artifact: null,
    install: { mode: args.kiriPath ? "preexisting-cli" : "package", steps: [] },
    readiness: {},
    capabilities: {
      artifactIntegrity: false,
      artifactSignature: "not_executed",
      packageInstall: false,
      platformSetup: false,
      engineStart: false,
      socketOrEndpoint: false,
      imagePull: false,
      imageDigestPinned: false,
      containerCreate: false,
      volumeFileRoundTrip: false,
      networkAttach: false,
      windowsNoAssistantWindow: "not_applicable",
      browser: "not_executed",
      cleanup: false,
    },
    commands: [],
    errors: [],
    createdAt: new Date().toISOString(),
  };
  const record = (result) => recordProbeCommand(report.commands, result);
  const fail = (kind, message) => {
    report.outcome = "failed";
    report.blockerClass = kind;
    report.errors.push({ kind, message: clip(message) });
  };
  let temp;
  let corePass = false;
  let kiriCli = args.kiriPath;
  let linuxSudo = false;

  if (args.expectArch && args.expectArch !== arch) {
    report.outcome = "blocked";
    report.blockerClass = "runner-architecture-mismatch";
    report.errors.push({
      kind: report.blockerClass,
      message: `expected ${args.expectArch}, observed ${arch}`,
    });
  }

  const invokeKiri = async (kiriArgs, options = {}) => {
    if (report.blockerClass === "runner-architecture-mismatch")
      throw new Error(report.errors[0]?.message);
    if (linuxSudo) {
      return record(
        await command(
          "sudo",
          [
            "-u",
            process.env.USER ?? "runner",
            "env",
            "KIRI_SOCKET=/run/kiri/docker.sock",
            "kiri",
            ...kiriArgs,
          ],
          options,
        ),
      );
    }
    if (!kiriCli) throw new Error("kiri CLI path is not established");
    return record(command(kiriCli, kiriArgs, options));
  };

  try {
    if (report.blockerClass === "runner-architecture-mismatch") {
      throw new Error(report.errors[0]?.message ?? "runner architecture mismatch");
    }
    temp = await mkdtemp(join(tmpdir(), "modus-kiri-rev002-"));
    let artifact;
    if (!args.kiriPath) {
      let packageManager = null;
      let packageBinary = null;
      if (platform === "linux") {
        const managers = [
          ["deb", "apt-get"],
          ["rpm", "dnf"],
          ["rpm", "zypper"],
          ["rpm", "yum"],
        ];
        for (const [kind, binary] of managers) {
          const found = await record(command("sh", ["-c", `command -v ${binary}`]));
          if (found.ok && found.stdout.trim()) {
            packageManager = kind;
            packageBinary = binary;
            break;
          }
        }
        if (!packageManager) throw new Error("no supported Linux package manager found");
      }
      artifact = selectArtifact(matrix, platform, arch, packageManager);
      const packagePath = join(temp, artifact.package);
      const download = await record(
        command(
          "curl",
          [
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--max-time",
            "300",
            artifact.url,
            "-o",
            packagePath,
          ],
          { timeout: 320_000 },
        ),
      );
      if (!download.ok)
        throw new Error(`artifact download failed: ${download.stderr || download.error}`);
      const measured = await sha256File(packagePath);
      const details = await stat(packagePath);
      report.artifact = {
        package: artifact.package,
        url: artifact.url,
        sha256Expected: artifact.sha256,
        sha256Measured: measured,
        bytes: details.size,
        hashVerified: measured === artifact.sha256,
      };
      report.capabilities.artifactIntegrity = measured === artifact.sha256;
      if (!report.capabilities.artifactIntegrity) {
        throw new Error(
          `artifact SHA-256 mismatch: expected ${artifact.sha256}, measured ${measured}`,
        );
      }

      if (platform === "linux") {
        if (packageManager === "deb") {
          const update = await record(
            command("sudo", [packageBinary, "update"], { timeout: 180_000 }),
          );
          if (!update.ok)
            throw new Error(`package index update failed: ${update.stderr || update.error}`);
        }
        const installerArgs =
          packageManager === "deb"
            ? ["install", "-y", packagePath]
            : packageBinary === "zypper"
              ? ["--non-interactive", "install", "--allow-unsigned-rpm", packagePath]
              : ["install", "-y", packagePath];
        const install = await record(
          command("sudo", [packageBinary, ...installerArgs], { timeout: 180_000 }),
        );
        if (!install.ok)
          throw new Error(`package install failed: ${install.stderr || install.error}`);
        report.capabilities.packageInstall = true;
        report.artifactSignature = {
          status:
            packageManager === "deb"
              ? "sha256-pinned-no-package-signature-check"
              : "sha256-pinned-rpm-signature-not-required-by-persona",
          mechanism: "sha256 pin in probe and matrix",
        };
        report.capabilities.artifactSignature = report.artifactSignature.status;
        const setup = await record(
          command("sudo", ["kiri", "host-access", process.env.USER ?? "runner"], {
            timeout: 60_000,
          }),
        );
        report.install.steps.push({
          step: "host-access",
          ok: setup.ok,
          stdout: setup.stdout,
          stderr: setup.stderr,
        });
        report.capabilities.platformSetup = setup.ok;
        const linuxIdentity = await record(
          command("sudo", ["-u", process.env.USER ?? "runner", "id"], { timeout: 10_000 }),
        );
        report.readiness.linuxUserAccess = {
          user: process.env.USER ?? "runner",
          id: linuxIdentity.stdout,
          ok: linuxIdentity.ok,
        };
        linuxSudo = true;
        kiriCli = "kiri";
      } else if (platform === "macos") {
        const attach = await record(
          command("hdiutil", ["attach", "-nobrowse", "-readonly", packagePath], {
            timeout: 60_000,
          }),
        );
        if (!attach.ok) throw new Error(`DMG attach failed: ${attach.stderr || attach.error}`);
        const mount = findDmgMountPoint(attach.stdout);
        if (!mount) throw new Error("DMG attach did not report a /Volumes mount point");
        const target = join(os.homedir(), "Applications", "Kiri.app");
        try {
          await mkdir(join(os.homedir(), "Applications"), { recursive: true });
          if (await pathExists(target)) {
            report.install.mode = "preexisting-app";
            report.install.steps.push({
              step: "copy-app",
              ok: false,
              reason: "target already exists; not overwritten",
            });
          } else {
            const copy = await record(
              command("ditto", [join(mount, "Kiri.app"), target], { timeout: 120_000 }),
            );
            if (!copy.ok) throw new Error(`Kiri.app copy failed: ${copy.stderr || copy.error}`);
            report.capabilities.packageInstall = true;
            report.capabilities.platformSetup = true;
          }
        } finally {
          const detach = await record(command("hdiutil", ["detach", mount], { timeout: 30_000 }));
          report.install.steps.push({ step: "detach-dmg", ok: detach.ok, stderr: detach.stderr });
        }
        const appPath = join(target, "Contents", "MacOS", "..", "..");
        const codesign = await record(
          command("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath], {
            timeout: 30_000,
          }),
        );
        const spctl = await record(command("spctl", ["-a", "-vv", appPath], { timeout: 30_000 }));
        report.artifactSignature = {
          codesignOk: codesign.ok,
          spctlOk: spctl.ok,
          spctl: spctl.stdout || spctl.stderr,
        };
        report.capabilities.artifactSignature = codesign.ok && spctl.ok;
        kiriCli = join(target, "Contents", "MacOS", "kiri");
      } else if (platform === "windows") {
        const escapedPackagePath = packagePath.replaceAll("'", "''");
        const signatureScript = [
          "$ErrorActionPreference = 'Stop'",
          "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
          "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security')",
          `$s = Get-AuthenticodeSignature -LiteralPath '${escapedPackagePath}'`,
          "[pscustomobject]@{status = [string]$s.Status; signer = $s.SignerCertificate.Subject} | ConvertTo-Json -Compress",
        ].join("; ");
        const signature = await record(
          command(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", signatureScript],
            { timeout: 30_000 },
          ),
        );
        report.artifactSignature = parseWindowsPackageSignature(signature);
        report.capabilities.artifactSignature = report.artifactSignature.status === "Valid";
        const install = await record(
          command("msiexec.exe", ["/i", packagePath, "/qn", "/norestart"], { timeout: 180_000 }),
        );
        if (!install.ok && install.status !== 3010) {
          throw new Error(`MSI install failed: ${install.stderr || install.error}`);
        }
        report.capabilities.packageInstall = true;
        report.install.steps.push({ step: "msiexec", restartRequired: install.status === 3010 });
        report.capabilities.platformSetup = install.ok || install.status === 3010;
        const localAppData = process.env.LOCALAPPDATA;
        if (!localAppData) throw new Error("LOCALAPPDATA is not set");
        kiriCli = join(localAppData, "Kiri", "bin", "kiri.exe");
      }
    } else {
      report.artifact = {
        package: null,
        url: null,
        sha256Expected: null,
        sha256Measured: null,
        hashVerified: null,
      };
      report.capabilities.artifactIntegrity = "not_executed";
      report.capabilities.packageInstall = "not_executed";
    }

    if (platform === "windows") {
      const wslStatus = await record(command("wsl.exe", ["--status"], { timeout: 15_000 }));
      const wslList = await record(
        command("wsl.exe", ["--list", "--verbose"], { timeout: 15_000 }),
      );
      report.readiness.wsl = {
        status: { ok: wslStatus.ok, stdout: wslStatus.stdout, stderr: wslStatus.stderr },
        distributions: { ok: wslList.ok, stdout: wslList.stdout, stderr: wslList.stderr },
      };
    }

    if (platform === "linux") {
      let socketReady = false;
      for (let attempt = 0; attempt < 30 && !socketReady; attempt += 1) {
        socketReady = await pathExists("/run/kiri/docker.sock");
        if (!socketReady) await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
      }
      report.readiness.socketPath = "/run/kiri/docker.sock";
      report.capabilities.socketOrEndpoint = socketReady;
    }

    if (platform === "linux") {
      const active = await record(
        command("systemctl", ["is-active", "kiri.service"], { timeout: 10_000 }),
      );
      report.readiness.engineStart = {
        mechanism: "systemd kiri.service",
        active: active.stdout.trim(),
        ok: active.ok && active.stdout.trim() === "active",
      };
      report.capabilities.engineStart =
        report.readiness.engineStart.ok && report.capabilities.socketOrEndpoint === true;
    } else {
      const engineStart = await invokeKiri(["engine", "start"], { timeout: 180_000 });
      report.readiness.engineStart = {
        ok: engineStart.ok,
        stdout: engineStart.stdout,
        stderr: engineStart.stderr,
      };
      report.capabilities.engineStart =
        engineStart.ok && !/does not support virtualization|failed|error/i.test(engineStart.stderr);
    }

    const [doctor, info, status] = await Promise.all([
      invokeKiri(["doctor", "--json"], { timeout: 30_000 }),
      invokeKiri(["info", "--format", "{{.OSType}}"], { timeout: 30_000 }),
      invokeKiri(["engine", "status", "--json"], { timeout: 30_000 }),
    ]);
    report.readiness.doctor = { ok: doctor.ok, stdout: doctor.stdout, stderr: doctor.stderr };
    report.readiness.infoOSType = info.stdout.trim();
    report.readiness.engineStatus = status.stdout;
    if (!report.capabilities.socketOrEndpoint)
      report.capabilities.socketOrEndpoint = info.ok && info.stdout.trim() === "linux";

    const image = args.image;
    const pull = await invokeKiri(["pull", image], { timeout: 240_000 });
    report.capabilities.imagePull = pull.ok;
    const imageInspect = pull.ok
      ? await invokeKiri(
          [
            "image",
            "inspect",
            image,
            "--format",
            "{{json .RepoDigests}}|{{.Id}}|{{.Architecture}}|{{.Os}}",
          ],
          { timeout: 30_000 },
        )
      : { ok: false, stdout: "", stderr: "image pull failed" };
    const expectedImageDigest = image.includes("@sha256:") ? image.split("@").at(-1) : null;
    report.readiness.imageInspect = { ok: imageInspect.ok, stdout: imageInspect.stdout };
    report.capabilities.imageDigestPinned =
      imageInspect.ok &&
      (!expectedImageDigest || imageInspect.stdout.includes(expectedImageDigest));

    const name = args.runId.replaceAll(/[^a-zA-Z0-9_.-]/g, "-").toLowerCase();
    const cleanup = async () => {
      const results = [];
      results.push(await invokeKiri(["rm", "-f", name], { timeout: 30_000 }));
      results.push(await invokeKiri(["volume", "rm", name], { timeout: 30_000 }));
      results.push(await invokeKiri(["network", "rm", name], { timeout: 30_000 }));
      report.capabilities.cleanup = results.every(
        (result) =>
          result.ok ||
          /no such|not found/i.test(`${result.stdout}\n${result.stderr}\n${result.error ?? ""}`),
      );
    };

    const markSmokeFailure = (step, result) => {
      const text = `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`;
      report.outcome = "blocked";
      if (
        platform === "windows" &&
        step === "image-pull" &&
        windowsFirstRunRequired(report.readiness.engineStart)
      ) {
        report.blockerClass = "windows-first-run-setup-required";
        report.errors.push({
          kind: report.blockerClass,
          message: report.readiness.engineStart.stderr,
        });
        return;
      }
      report.blockerClass = /virtualization/i.test(text)
        ? "host-virtualization-unavailable"
        : `${step}-failed`;
      report.errors.push({ kind: report.blockerClass, message: result.stderr || result.error });
    };

    try {
      if (!pull.ok) {
        markSmokeFailure("image-pull", pull);
      } else {
        const network = await invokeKiri([
          "network",
          "create",
          "--label",
          `praxis.rev002=${args.runId}`,
          name,
        ]);
        if (!network.ok) {
          markSmokeFailure("network-create", network);
        } else {
          const volume = await invokeKiri([
            "volume",
            "create",
            "--label",
            `praxis.rev002=${args.runId}`,
            name,
          ]);
          if (!volume.ok) {
            markSmokeFailure("volume-create", volume);
          } else {
            const create = await invokeKiri([
              "container",
              "create",
              "--name",
              name,
              "--label",
              `praxis.rev002=${args.runId}`,
              "--network",
              name,
              "--mount",
              `type=volume,source=${name},target=/probe`,
              image,
              "sleep",
              "45",
            ]);
            report.capabilities.containerCreate = create.ok;
            if (!create.ok) {
              markSmokeFailure("container-create", create);
            } else {
              const start = await invokeKiri(["start", name], { timeout: 30_000 });
              report.readiness.containerStart = { ok: start.ok, stderr: start.stderr };
              const roundTrip = await invokeKiri([
                "exec",
                name,
                "sh",
                "-c",
                "printf rev002-ok >/probe/marker && cat /probe/marker",
              ]);
              report.capabilities.volumeFileRoundTrip =
                roundTrip.ok && roundTrip.stdout.includes("rev002-ok");
              const inspect = await invokeKiri([
                "container",
                "inspect",
                "--format",
                "{{json .Mounts}}|{{json .NetworkSettings.Networks}}",
                name,
              ]);
              report.capabilities.networkAttach = inspect.ok && inspect.stdout.includes(name);
              report.readiness.containerInspect = inspect.stdout;
              if (platform === "windows") {
                const processList = await record(
                  command(
                    "powershell.exe",
                    [
                      "-NoProfile",
                      "-Command",
                      'Get-CimInstance Win32_Process | Where-Object { $_.Name -like "*kiri*" } | Select-Object Name,ProcessId,ExecutablePath | ConvertTo-Json -Compress',
                    ],
                    { timeout: 15_000 },
                  ),
                );
                report.readiness.windowsKiriProcesses = processList.stdout;
                report.capabilities.windowsNoAssistantWindow =
                  processList.ok && !/kiri-win(?:\.exe)?/i.test(processList.stdout);
              }
              corePass =
                report.capabilities.artifactIntegrity === true &&
                report.capabilities.packageInstall === true &&
                report.capabilities.platformSetup === true &&
                report.capabilities.engineStart === true &&
                report.capabilities.socketOrEndpoint === true &&
                report.capabilities.imagePull === true &&
                report.capabilities.imageDigestPinned === true &&
                report.capabilities.containerCreate === true &&
                report.capabilities.volumeFileRoundTrip === true &&
                report.capabilities.networkAttach === true &&
                (platform !== "windows" || report.capabilities.windowsNoAssistantWindow === true);
              report.outcome = corePass ? "pass-candidate" : "failed";
            }
          }
        }
      }
    } finally {
      await cleanup();
    }

    if (report.outcome === "pass-candidate") {
      report.outcome = report.capabilities.cleanup === true ? "runtime-pass" : "failed";
      if (report.outcome === "failed") report.blockerClass = "cleanup-failed";
    } else if (report.outcome !== "blocked") {
      report.outcome = "failed";
    }
    if (report.outcome !== "runtime-pass" && !report.blockerClass) {
      report.blockerClass = report.outcome === "blocked" ? "blocked" : "capability-proof-failed";
    }
  } catch (error) {
    if (report.blockerClass !== "runner-architecture-mismatch") {
      fail("probe-exception", error instanceof Error ? error.message : String(error));
    }
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(
    JSON.stringify({ outcome: report.outcome, blockerClass: report.blockerClass, output }, null, 2),
  );
  process.exitCode = report.outcome === "runtime-pass" ? 0 : 1;
}

export function validatesMeasuredArtifactEvidence(report) {
  return Boolean(
    report.artifact &&
      /^[0-9a-f]{64}$/.test(report.artifact.sha256Measured ?? "") &&
      /^[0-9a-f]{64}$/.test(report.artifact.sha256Expected ?? "") &&
      report.artifact.hashVerified === true &&
      report.artifact.sha256Measured === report.artifact.sha256Expected,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
