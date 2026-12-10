import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function parseMeasurementEnv(text) {
  const measurements = {};
  for (const line of text.trim().split("\n")) {
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const value = Number(line.slice(separator + 1));
    if (Number.isFinite(value)) measurements[line.slice(0, separator)] = value;
  }
  return measurements;
}

export function availableBytes(cwd = process.cwd()) {
  const output = execFileSync("df", ["-P", "."], { cwd, encoding: "utf8" });
  const dataLine = output.trim().split("\n")[1];
  return Number(dataLine.trim().split(/\s+/)[3]) * 1024;
}

export function memoryBytes(meminfo = readFileSync("/proc/meminfo", "utf8")) {
  const values = {};
  for (const line of meminfo.split("\n")) {
    const match = line.match(/^(MemTotal|MemAvailable):\s+(\d+) kB$/);
    if (match) values[match[1]] = Number(match[2]) * 1024;
  }
  return values;
}

export function buildRunnerDiskUsageReport(measurements) {
  return {
    schemaVersion: 1,
    kind: "rev017-runner-disk-usage",
    unit: "bytes",
    measurements,
    diskDeduplication:
      "rev017-payload/model.gguf is a hardlink to model-cache/model.gguf and the workflow verifies identical inode numbers, so the pinned GGUF occupies one host-side copy instead of two; the Kiri volume copy is the single container-side copy required by docker cp.",
    timeoutDerivation:
      "55 minutes derives from the measured 7B strict proof step of 13m20s scaled by the 14B/7B GGUF size ratio 1.919 (about 25m35s), plus download/setup/image time and headroom; PROOF_TIMEOUT_MS remains 60 minutes as the inner harness bound.",
    memoryDerivation:
      "the local llama-server context is 16384 tokens because the measured strict prompt is about 4.8k tokens and Pi reserves 4096 tokens of context safety before the 4096-token output cap: 4.8k + 4096 + 4096 is about 12.9k, below 16384. At 16384 tokens the fp16 KV bound is about 3.22GiB; together with the 8.99GB GGUF and runtime overhead this fits within the measured runner memory availability of about 15.9GB after the first 14B proof. MEM_TOTAL_BYTES and MEM_AVAILABLE_AFTER_PROOF_BYTES are recorded in measurements as the proof-time memory verification.",
  };
}

export function writeRunnerDiskUsageReport({ envPath, outputPath, cwd = process.cwd() }) {
  const measurements = existsSync(envPath)
    ? parseMeasurementEnv(readFileSync(envPath, "utf8"))
    : {};
  measurements.AVAILABLE_AFTER_PROOF_BYTES = availableBytes(cwd);
  const memory = memoryBytes();
  measurements.MEM_TOTAL_BYTES = memory.MemTotal;
  measurements.MEM_AVAILABLE_AFTER_PROOF_BYTES = memory.MemAvailable;
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    `${JSON.stringify(buildRunnerDiskUsageReport(measurements), null, 2)}\n`,
  );
}

const invokedAsScript =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedAsScript) {
  const [envPath, outputPath] = process.argv.slice(2);
  if (!envPath || !outputPath) {
    throw new Error(
      "usage: node write-rev017-runner-disk-usage.mjs <measurements.env> <output.json>",
    );
  }
  writeRunnerDiskUsageReport({ envPath, outputPath });
}
