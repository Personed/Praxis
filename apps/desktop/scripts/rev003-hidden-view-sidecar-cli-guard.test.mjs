import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, test } from "vitest";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = dirname(scriptsDir);
const sidecarBundle = join(desktopRoot, "out", "sidecar", "index.js");

function runDirectCli(scriptName) {
  try {
    const result = execFileSync(process.execPath, [join(scriptsDir, scriptName)], {
      cwd: desktopRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout: result, stderr: "" };
  } catch (error) {
    return {
      code: error.status,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

function bootSidecar() {
  const configHome = mkdtempSync(join(tmpdir(), "modus-sidecar-boot-"));
  const child = spawn(process.execPath, [sidecarBundle], {
    cwd: desktopRoot,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      MODUS_RPC_TOKEN: "sidecar-cli-guard-test",
      MODUS_RPC_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let settled = false;
  return new Promise((resolve) => {
    const finish = (reason, code = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      rmSync(configHome, { recursive: true, force: true });
      resolve({ reason, code, stdout, stderr });
    };
    const timer = setTimeout(() => finish("timeout"), 8_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.includes("MODUS_RPC_READY ")) finish("ready");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("exit", (code) => finish("exit", code));
    child.on("error", () => finish("spawn-error"));
  });
}

beforeAll(() => {
  execFileSync("npm", ["run", "build:sidecar:index"], {
    cwd: desktopRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}, 30_000);

describe("hidden-view sidecar CLI guards", () => {
  test("bundled validator CLI blocks do not prevent sidecar RPC readiness", async () => {
    const boot = await bootSidecar();
    expect(boot.stderr).not.toContain("usage: node validate-rev003-hidden-view");
    expect(boot.stdout).toContain("MODUS_RPC_READY ");
    expect(boot.reason).toBe("ready");
  }, 15_000);

  test.each([
    [
      "validate-rev003-hidden-view-contract.mjs",
      2,
      "usage: node validate-rev003-hidden-view-contract.mjs CONTRACT.json [FIXTURE.json]",
    ],
    [
      "validate-rev003-hidden-view-evidence.mjs",
      2,
      "usage: node validate-rev003-hidden-view-evidence.mjs EVIDENCE.json [--root DIR]",
    ],
    [
      "assemble-rev003-hidden-view-evidence.mjs",
      1,
      'The "paths[0]" argument must be of type string. Received undefined',
    ],
    [
      "package-rev003-hidden-view-evidence.mjs",
      1,
      "captureDir is required",
    ],
  ])("%s still executes as a direct CLI", (scriptName, code, stderrText) => {
    const result = runDirectCli(scriptName);
    expect(result.code).toBe(code);
    expect(result.stderr).toContain(stderrText);
  });
});
