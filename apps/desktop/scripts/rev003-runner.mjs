#!/usr/bin/env node

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { validateRev003EvidenceManifest } from "./validate-rev003-evidence.mjs";

const execFileAsync = promisify(execFile);
const expectedAgentBrowser = "0.39.4";
const persistenceKey = "rev003.persistence";
const persistenceValue = "rev003-ok";

export const rev003Variants = [
  { name: "baseline", mode: "normal", expectedOutcome: "pass" },
  { name: "defective", mode: "corrupt-on-read", expectedOutcome: "fail" },
];

export function fixtureHtml() {
  return `<!doctype html>
<meta charset="utf-8">
<title>REV-003 persistence fixture</title>
<div id="state" data-state="loading" data-value=""></div>
<section id="interaction" data-count="0" data-note="" data-confirmed="false">
  <button id="increment" type="button">increment</button>
  <input id="note" aria-label="note">
  <label><input id="confirm" type="checkbox"> confirm</label>
</section>
<div style="height: 1200px">scroll fixture</div>
<script>
const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "normal";
const key = ${JSON.stringify(persistenceKey)};
const correct = ${JSON.stringify(persistenceValue)};
let value = localStorage.getItem(key);
let state = "reloaded";
if (value === null) {
  value = correct;
  localStorage.setItem(key, value);
  state = "written";
} else if (mode === "corrupt-on-read") {
  value = value + "-corrupted";
}
const element = document.getElementById("state");
element.dataset.state = state;
element.dataset.value = value;
element.dataset.mode = mode;
element.textContent = state + ":" + value;
const interaction = document.getElementById("interaction");
let count = 0;
function renderInteraction() {
  interaction.dataset.count = String(count);
  interaction.dataset.note = document.getElementById("note").value;
  interaction.dataset.confirmed = String(document.getElementById("confirm").checked);
}
document.getElementById("increment").addEventListener("click", () => {
  count += 1;
  renderInteraction();
});
document.getElementById("note").addEventListener("input", renderInteraction);
document.getElementById("confirm").addEventListener("change", renderInteraction);
renderInteraction();
</script>`;
}

export function evaluatePersistenceAssertions(firstLoad, afterReload, finalCheckpoint) {
  const assertions = [];
  const add = (id, pass, details) =>
    assertions.push({ id, outcome: pass ? "pass" : "fail", details });
  add("initial-write", firstLoad?.state === "written" && firstLoad?.value === persistenceValue, {
    observed: firstLoad,
    expected: { state: "written", value: persistenceValue },
  });
  add(
    "persistence-after-reload",
    afterReload?.state === "reloaded" && afterReload?.value === persistenceValue,
    { observed: afterReload, expected: { state: "reloaded", value: persistenceValue } },
  );
  if (finalCheckpoint !== undefined) {
    add(
      "interaction-checkpoint",
      finalCheckpoint?.interactionCount === "2" &&
        finalCheckpoint?.note === "rev003-video-interaction" &&
        finalCheckpoint?.confirmed === "true",
      {
        observed: finalCheckpoint,
        expected: {
          interactionCount: "2",
          note: "rev003-video-interaction",
          confirmed: "true",
        },
      },
    );
  }
  return assertions;
}

const datasetExpression = `JSON.stringify({
state:document.getElementById('state')?.dataset.state,
value:document.getElementById('state')?.dataset.value,
mode:document.getElementById('state')?.dataset.mode,
interactionCount:document.getElementById('interaction')?.dataset.count,
note:document.getElementById('interaction')?.dataset.note,
confirmed:document.getElementById('interaction')?.dataset.confirmed
})`;

export function parseRev003Args(argv) {
  const args = {
    agentBrowser: "/opt/persona/node_modules/.bin/agent-browser",
    browser: "/usr/bin/chromium",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error(`invalid argument: ${key}`);
    args[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  for (const field of [
    "output",
    "runId",
    "attemptId",
    "imageDigest",
    "kiriVersion",
    "networkPolicy",
  ]) {
    if (!args[field])
      throw new Error(
        `missing required --${field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      );
  }
  if (!["none", "web"].includes(args.networkPolicy))
    throw new Error("--network-policy must be none or web; restricted is not supported by Kiri");
  if (!/^sha256:[0-9a-f]{64}$/.test(args.imageDigest))
    throw new Error(
      "--image-digest must be an OCI sha256 digest supplied by the outer Kiri orchestrator",
    );
  return args;
}

async function command(executable, args, timeout = 30_000) {
  try {
    const result = await execFileAsync(executable, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: result.stdout, stderr: result.stderr, executable, args };
  } catch (error) {
    return {
      ok: false,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? String(error),
      executable,
      args,
    };
  }
}

async function artifactFile(outputRoot, path, runId, attemptId, kind, extra = {}) {
  const absolute = join(outputRoot, path);
  const bytes = await readFile(absolute).catch(() => null);
  if (!bytes) return null;
  const details = await stat(absolute);
  return {
    kind,
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: details.size,
    runId,
    attemptId,
    ...extra,
  };
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function fixtureServer() {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(fixtureHtml());
  });
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolvePromise(server));
  });
}

function parseDataset(stdout) {
  const decode = (text) => {
    const value = JSON.parse(text);
    return typeof value === "string" ? JSON.parse(value) : value;
  };
  try {
    return decode(stdout.trim());
  } catch {
    const match = stdout.match(/\{.*\}/s);
    if (!match) return null;
    try {
      return decode(match[0]);
    } catch {
      return null;
    }
  }
}

async function probeVideo(videoPath) {
  const probe = await command("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    videoPath,
  ]);
  if (!probe.ok) return { ok: false, detail: probe.stderr || probe.stdout };
  try {
    const duration = Number(JSON.parse(probe.stdout).format?.duration ?? 0);
    return { ok: duration > 0, duration };
  } catch (error) {
    return { ok: false, detail: String(error) };
  }
}

async function runVariant({ variant, args, outputRoot, fixtureUrl, environment }) {
  const session = `${args.runId}-${args.attemptId}-${variant.name}`.replace(
    /[^a-zA-Z0-9_.-]/g,
    "-",
  );
  const directory = join(outputRoot, variant.name);
  await mkdir(directory, { recursive: true });
  const paths = {
    screenshot: `${variant.name}/final.png`,
    video: `${variant.name}/video.webm`,
    trace: `${variant.name}/trace.json`,
    report: `${variant.name}/report.json`,
  };
  const absolute = Object.fromEntries(
    Object.entries(paths).map(([key, value]) => [key, join(outputRoot, value)]),
  );
  const commands = [];
  const errors = [];
  let firstLoad = null;
  let afterReload = null;
  let finalCheckpoint = null;
  let assertions = [];

  const agent = async (agentArgs, timeout = 30_000, required = true) => {
    const result = await command(args.agentBrowser, [...agentArgs, "--session", session], timeout);
    commands.push({
      argv: [args.agentBrowser, ...agentArgs, "--session", session],
      ok: result.ok,
      stdout: result.stdout.slice(0, 4000),
      stderr: result.stderr.slice(0, 4000),
    });
    if (!result.ok && required)
      throw new Error(result.stderr || result.stdout || `agent-browser ${agentArgs[0]} failed`);
    return result;
  };

  try {
    await agent(["open", "--headed"], 30_000);
    await agent(["trace", "start"]);
    await agent(["record", "start", absolute.video, fixtureUrl, "--cursor", "--fps", "30"], 60_000);
    await agent(["wait", "#state"], 15_000);
    const first = await agent(["eval", datasetExpression]);
    firstLoad = parseDataset(first.stdout);
    await agent(["reload"]);
    await agent(["wait", "#state"], 15_000);
    const second = await agent(["eval", datasetExpression]);
    afterReload = parseDataset(second.stdout);

    await agent(["click", "#increment"], 15_000);
    await agent(["wait", "350"], 5_000);
    await agent(["click", "#increment"], 15_000);
    await agent(["wait", "350"], 5_000);
    await agent(["fill", "#note", "rev003-video-interaction"], 15_000);
    await agent(["wait", "350"], 5_000);
    await agent(["check", "#confirm"], 15_000);
    await agent(["wait", "350"], 5_000);
    await agent(["scroll", "down", "320"], 15_000);
    await agent(["wait", "350"], 5_000);
    await agent(["scroll", "up", "320"], 15_000);
    await agent(["wait", "350"], 5_000);

    const final = await agent(["eval", datasetExpression]);
    finalCheckpoint = parseDataset(final.stdout);
    assertions = evaluatePersistenceAssertions(firstLoad, afterReload, finalCheckpoint);
    await agent(["screenshot", absolute.screenshot], 30_000);
  } catch (error) {
    errors.push({ kind: "execution", message: String(error) });
    if (assertions.length === 0)
      assertions = [{ id: "execution", outcome: "fail", details: { message: String(error) } }];
  } finally {
    await agent(["record", "stop"], 60_000, false).catch(() => null);
    await agent(["trace", "stop", absolute.trace], 30_000, false).catch(() => null);
    await agent(["close"], 15_000, false).catch(() => null);
  }

  const videoProbe = await probeVideo(absolute.video);
  const observedOutcome =
    errors.length === 0 && assertions.every((assertion) => assertion.outcome === "pass")
      ? "pass"
      : "fail";
  const report = {
    schemaVersion: 2,
    runId: args.runId,
    attemptId: args.attemptId,
    variant: variant.name,
    mode: variant.mode,
    expectedOutcome: variant.expectedOutcome,
    observedOutcome,
    assertions,
    observations: {
      firstLoad,
      afterReload,
      finalCheckpoint,
    },
    errors,
    commands,
    browserSession: session,
    environment,
    note: "This report is runner-generated evidence input, not independent reviewer homologation.",
  };
  await writeJson(absolute.report, report);

  const artifacts = [
    await artifactFile(outputRoot, paths.screenshot, args.runId, args.attemptId, "screenshot"),
    await artifactFile(outputRoot, paths.video, args.runId, args.attemptId, "video", {
      finalized: true,
      includesFinalCheckpoint: true,
      playableVerified: videoProbe.ok,
      playbackProbe: videoProbe,
    }),
    await artifactFile(outputRoot, paths.trace, args.runId, args.attemptId, "trace", {
      sameExecution: true,
    }),
    await artifactFile(outputRoot, paths.report, args.runId, args.attemptId, "report"),
  ].filter(Boolean);

  return {
    name: variant.name,
    expectedOutcome: variant.expectedOutcome,
    observedOutcome,
    assertions,
    defectDetection:
      variant.name === "defective"
        ? {
            detected: observedOutcome === "fail",
            mechanism: "persistence oracle mismatch or execution failure",
          }
        : undefined,
    artifacts,
  };
}

async function measuredEnvironment(args) {
  if (process.platform !== "linux")
    throw new Error("REV-003 runner must execute inside the Linux Kiri container");
  const [chromium, agentBrowser, ffmpeg, ffprobe, sharedMemory] = await Promise.all([
    command(args.browser, ["--version"], 10_000),
    command(args.agentBrowser, ["--version"], 10_000),
    command("ffmpeg", ["-version"], 10_000),
    command("ffprobe", ["-version"], 10_000),
    command("df", ["-m", "/dev/shm"], 10_000),
  ]);
  if (!chromium.ok) throw new Error(`Chromium executable unavailable: ${chromium.stderr}`);
  if (!agentBrowser.ok) throw new Error(`agent-browser unavailable: ${agentBrowser.stderr}`);
  if (!agentBrowser.stdout.includes(expectedAgentBrowser))
    throw new Error(
      `agent-browser must be ${expectedAgentBrowser}; observed ${agentBrowser.stdout.trim()}`,
    );
  if (!ffmpeg.ok || !ffprobe.ok)
    throw new Error("ffmpeg/ffprobe are required for durable video evidence");
  if (!process.env.DISPLAY)
    throw new Error("DISPLAY is required for the headed Xvfb browser profile");
  const browserArgs = process.env.AGENT_BROWSER_ARGS ?? "";
  if (browserArgs !== "--no-sandbox,--disable-dev-shm-usage")
    throw new Error(`unexpected Chromium sandbox policy: ${browserArgs || "unset"}`);
  if (!sharedMemory.ok) throw new Error(`cannot measure /dev/shm: ${sharedMemory.stderr}`);
  return {
    os: "linux",
    arch: process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch,
    kiriVersion: args.kiriVersion,
    imageDigest: args.imageDigest,
    chromium: chromium.stdout.trim(),
    agentBrowser: agentBrowser.stdout.trim(),
    ffmpeg: ffmpeg.stdout.split("\n")[0] ?? "present",
    networkPolicy: args.networkPolicy,
    browserArgs,
    display: process.env.DISPLAY,
    effectiveUser: `${process.getuid?.()}:${process.getgid?.()}`,
    sharedMemory: sharedMemory.stdout.trim().split("\n").at(-1) ?? sharedMemory.stdout.trim(),
  };
}

export async function runRev003Proof(args) {
  const outputRoot = resolve(args.output);
  await mkdir(outputRoot, { recursive: true });
  const environment = await measuredEnvironment(args);
  const server = await fixtureServer();
  try {
    const port = server.address().port;
    const variants = [];
    for (const variant of rev003Variants) {
      const fixtureUrl = `http://127.0.0.1:${port}/fixture.html?mode=${encodeURIComponent(variant.mode)}`;
      variants.push(await runVariant({ variant, args, outputRoot, fixtureUrl, environment }));
    }
    const manifest = {
      schemaVersion: 2,
      runId: args.runId,
      attemptId: args.attemptId,
      fixture: "persistence-after-reload",
      assertionContract: {
        persistenceKey,
        persistenceValue,
        interaction: {
          expectedCount: "2",
          expectedNote: "rev003-video-interaction",
          expectedConfirmed: "true",
          minimumVideoSeconds: 2,
        },
      },
      generatedAt: new Date().toISOString(),
      export: {
        completedBeforeContainerRemoval: true,
        note: "The outer orchestrator must mount this output directory outside the container and must not remove the container before this process exits successfully.",
      },
      environment,
      variants,
    };
    await writeJson(join(outputRoot, "manifest.json"), manifest);
    const validation = validateRev003EvidenceManifest(manifest, { artifactRoot: outputRoot });
    await writeJson(join(outputRoot, "validation.json"), validation);
    return { manifest, validation, outputRoot };
  } finally {
    await new Promise((resolvePromise) => server.close(() => resolvePromise()));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const args = parseRev003Args(process.argv.slice(2));
    const result = await runRev003Proof(args);
    console.log(
      JSON.stringify({ valid: result.validation.valid, errors: result.validation.errors }, null, 2),
    );
    process.exitCode = result.validation.valid ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
