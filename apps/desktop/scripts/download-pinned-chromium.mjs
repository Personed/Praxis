#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(DESKTOP_DIR, "..", "..");
const outputRoot = resolve(process.argv[2] ?? join(REPO_ROOT, "out", "pinned-chromium"));
const runtimePin = JSON.parse(
  readFileSync(join(DESKTOP_DIR, "scripts", "chromium-runtime.json"), "utf8"),
);
const chromiumVersion = runtimePin.version;
const platforms = {
  "linux-x64": "linux64",
  "darwin-arm64": "mac-arm64",
  "darwin-x64": "mac-x64",
  "win32-x64": "win64",
};
const platform = platforms[`${process.platform}-${process.arch}`];
if (!platform)
  throw new Error(`unsupported pinned Chromium platform ${process.platform}-${process.arch}`);
const binaryName =
  process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
const installDir = join(outputRoot, "chrome-headless-shell");
const binary = join(installDir, binaryName);
if (
  existsSync(binary) &&
  readFileSync(join(installDir, "VERSION"), "utf8").trim() === chromiumVersion
) {
  console.log(binary);
  process.exit(0);
}

mkdirSync(outputRoot, { recursive: true });
rmSync(installDir, { recursive: true, force: true });
const zipPath = join(outputRoot, `.chrome-headless-shell-${platform}.zip`);
const url = `https://storage.googleapis.com/chrome-for-testing-public/${chromiumVersion}/${platform}/chrome-headless-shell-${platform}.zip`;
console.error(`downloading pinned chrome-headless-shell ${chromiumVersion} (${platform})`);
const response = await fetch(url);
if (!response.ok) throw new Error(`pinned Chromium download failed: HTTP ${response.status}`);
writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
const AdmZip = createRequire(import.meta.url)("adm-zip");
const tmp = join(outputRoot, `.chrome-headless-shell-${platform}-tmp`);
rmSync(tmp, { recursive: true, force: true });
new AdmZip(zipPath).extractAllTo(tmp, true);
cpSync(join(tmp, `chrome-headless-shell-${platform}`), installDir, { recursive: true });
if (process.platform !== "win32") chmodSync(binary, 0o755);
writeFileSync(join(installDir, "VERSION"), `${chromiumVersion}\n`);
rmSync(zipPath, { force: true });
rmSync(tmp, { recursive: true, force: true });
console.log(binary);
