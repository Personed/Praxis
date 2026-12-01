// Generates electron-updater compatibility metadata for the last Electron release line
// (v0.1.21) while publishing Tauri-built artifacts. The Tauri updater consumes
// latest.json; existing Electron installs consume latest.yml/latest-mac.yml/
// latest-linux.yml. This script intentionally fails the release when a required
// updatable artifact is absent instead of publishing a manual-download-only release.
//
// CLI: node electron-updater-bridge.mjs <release-assets-dir> <tag>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** @param {string} file */
function sha512Base64(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("base64")));
  });
}

/** @param {string} file */
async function updateFileEntry(file) {
  return {
    url: basename(file),
    sha512: await sha512Base64(file),
    size: statSync(file).size,
  };
}

/**
 * @param {string[]} names
 * @param {RegExp} pattern
 * @param {string} label
 */
export function exactlyOne(names, pattern, label) {
  const matches = names.filter((name) => pattern.test(name));
  if (matches.length !== 1) {
    throw new Error(
      `expected exactly one ${label}; got ${matches.length}: ${matches.join(", ") || "none"}`,
    );
  }
  return matches[0];
}

function assertUpdaterSignature(file) {
  const signature = `${file}.sig`;
  if (!existsSync(signature) || statSync(signature).size === 0) {
    throw new Error(`${basename(file)} is missing its nonempty Tauri updater signature`);
  }
}

function assertZipContains(zipPath, entry) {
  const listing = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" });
  if (!listing.split(/\r?\n/).includes(entry)) {
    throw new Error(`${basename(zipPath)} does not contain ${entry}`);
  }
}

/**
 * Repackages a Tauri `.app.tar.gz` updater archive as the zip shape consumed by
 * electron-updater's MacUpdater. `zip -y` preserves the bundle's symlinks.
 *
 * @param {{ tarPath: string, outPath: string, expectedVersion?: string }} options
 */
export function createMacUpdaterZip({ tarPath, outPath, expectedVersion }) {
  const temp = mkdtempSync(join(tmpdir(), "modus-electron-mac-zip-"));
  try {
    const extractDir = join(temp, "extract");
    mkdirSync(extractDir, { recursive: true });
    execFileSync("tar", ["-xzf", tarPath, "-C", extractDir], { stdio: "inherit" });
    const apps = readdirSync(extractDir).filter((name) => {
      if (!name.endsWith(".app")) return false;
      try {
        return statSync(join(extractDir, name)).isDirectory();
      } catch {
        return false;
      }
    });
    if (apps.length !== 1) {
      throw new Error(
        `${basename(tarPath)} must contain exactly one root .app bundle; got ${apps.join(", ") || "none"}`,
      );
    }
    const appName = apps[0];
    const plist = `${appName}/Contents/Info.plist`;
    const plistPath = join(extractDir, plist);
    if (!existsSync(plistPath)) {
      throw new Error(`${basename(tarPath)} app bundle is missing Contents/Info.plist`);
    }
    const plistText = readFileSync(plistPath, "utf8");
    const plistValue = (key) =>
      new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plistText)?.[1];
    if (plistValue("CFBundleIdentifier") !== "dev.modus.desktop") {
      throw new Error(`${basename(tarPath)} app bundle has an unexpected CFBundleIdentifier`);
    }
    if (expectedVersion && plistValue("CFBundleShortVersionString") !== expectedVersion) {
      throw new Error(
        `${basename(tarPath)} app bundle version ${plistValue("CFBundleShortVersionString")} does not match ${expectedVersion}`,
      );
    }
    const executable = plistValue("CFBundleExecutable");
    if (!executable || executable.includes("/") || executable.includes("\\")) {
      throw new Error(`${basename(tarPath)} app bundle has an invalid CFBundleExecutable`);
    }
    const executablePath = join(extractDir, appName, "Contents", "MacOS", executable);
    if (!existsSync(executablePath) || (statSync(executablePath).mode & 0o111) === 0) {
      throw new Error(`${basename(tarPath)} app bundle executable is missing or not executable`);
    }
    rmSync(outPath, { force: true });
    execFileSync("zip", ["-qry", outPath, appName], { cwd: extractDir, stdio: "inherit" });
    assertZipContains(outPath, plist);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * @param {{ version: string, files: Array<Record<string, unknown>>, path: string, sha512: string, releaseDate: string }} info
 */
function serializeUpdateInfo(info) {
  const quote = (value) => JSON.stringify(String(value));
  const lines = [`version: ${quote(info.version)}`, "files:"];
  for (const file of info.files) {
    lines.push(
      `  - url: ${quote(file.url)}`,
      `    sha512: ${quote(file.sha512)}`,
      `    size: ${file.size}`,
    );
  }
  lines.push(
    `path: ${quote(info.path)}`,
    `sha512: ${quote(info.sha512)}`,
    `releaseDate: ${quote(info.releaseDate)}`,
  );
  return `${lines.join("\n")}\n`;
}

/**
 * @param {{ outPath: string, info: Record<string, unknown>, assetsDir: string }} options
 */
function writeAndValidateUpdateInfo({ outPath, info, assetsDir }) {
  writeFileSync(outPath, serializeUpdateInfo(/** @type never */ (info)));
  const serialized = readFileSync(outPath, "utf8");
  if (!serialized.includes(`version: ${JSON.stringify(String(info.version))}\n`)) {
    throw new Error(`${basename(outPath)} did not round-trip as valid update metadata`);
  }
  for (const file of /** @type Array<{ url?: unknown }> */ (info.files)) {
    if (typeof file.url !== "string" || !existsSync(join(assetsDir, file.url))) {
      throw new Error(`${basename(outPath)} references missing asset ${String(file.url)}`);
    }
    if (!serialized.includes(`url: ${JSON.stringify(file.url)}`)) {
      throw new Error(`${basename(outPath)} did not serialize asset ${file.url}`);
    }
  }
}

/**
 * Builds electron-updater metadata beside already staged Tauri release assets.
 * Returns the generated compatibility asset names.
 *
 * @param {string} assetsDir flat directory produced by latest-json.mjs
 * @param {string} tag release tag, for example v0.1.22
 */
export async function buildElectronUpdaterBridge(assetsDir, tag) {
  const version = tag.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`unsupported stable release tag ${tag}`);
  }
  const rootDir = resolve(assetsDir);
  const names = readdirSync(rootDir);
  const exact = (name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  const pathFor = (name) => join(rootDir, name);

  const windowsSetup = pathFor(
    exactlyOne(names, exact(`Modus_${version}_x64-setup.exe`), "Windows NSIS setup artifact"),
  );
  const linuxAppImage = pathFor(
    exactlyOne(names, exact(`Modus_${version}_amd64.AppImage`), "Linux AppImage artifact"),
  );
  const linuxDeb = pathFor(
    exactlyOne(names, exact(`Modus_${version}_amd64.deb`), "Linux deb artifact"),
  );
  const macX64Dmg = pathFor(
    exactlyOne(names, exact(`Modus_${version}_x64.dmg`), "macOS x64 dmg artifact"),
  );
  const macArmDmg = pathFor(
    exactlyOne(names, exact(`Modus_${version}_aarch64.dmg`), "macOS arm64 dmg artifact"),
  );
  const macX64Tar = pathFor(
    exactlyOne(names, exact(`Modus_${version}_x86_64.app.tar.gz`), "macOS x64 app updater archive"),
  );
  const macArmTar = pathFor(
    exactlyOne(
      names,
      exact(`Modus_${version}_aarch64.app.tar.gz`),
      "macOS arm64 app updater archive",
    ),
  );

  for (const signedArtifact of [windowsSetup, linuxAppImage, macX64Tar, macArmTar]) {
    assertUpdaterSignature(signedArtifact);
  }

  const macX64Zip = pathFor(`Modus-${version}-mac-x64.zip`);
  const macArmZip = pathFor(`Modus-${version}-mac-arm64.zip`);
  createMacUpdaterZip({ tarPath: macX64Tar, outPath: macX64Zip, expectedVersion: version });
  createMacUpdaterZip({ tarPath: macArmTar, outPath: macArmZip, expectedVersion: version });

  const releaseDate = new Date().toISOString();
  const [
    windowsEntry,
    appImageEntry,
    debEntry,
    x64ZipEntry,
    armZipEntry,
    x64DmgEntry,
    armDmgEntry,
  ] = await Promise.all([
    updateFileEntry(windowsSetup),
    updateFileEntry(linuxAppImage),
    updateFileEntry(linuxDeb),
    updateFileEntry(macX64Zip),
    updateFileEntry(macArmZip),
    updateFileEntry(macX64Dmg),
    updateFileEntry(macArmDmg),
  ]);

  writeAndValidateUpdateInfo({
    outPath: pathFor("latest.yml"),
    assetsDir: rootDir,
    info: {
      version,
      files: [windowsEntry],
      path: windowsEntry.url,
      sha512: windowsEntry.sha512,
      releaseDate,
    },
  });
  writeAndValidateUpdateInfo({
    outPath: pathFor("latest-mac.yml"),
    assetsDir: rootDir,
    info: {
      version,
      files: [x64ZipEntry, armZipEntry, x64DmgEntry, armDmgEntry],
      path: x64ZipEntry.url,
      sha512: x64ZipEntry.sha512,
      releaseDate,
    },
  });
  writeAndValidateUpdateInfo({
    outPath: pathFor("latest-linux.yml"),
    assetsDir: rootDir,
    info: {
      version,
      files: [appImageEntry, debEntry],
      path: appImageEntry.url,
      sha512: appImageEntry.sha512,
      releaseDate,
    },
  });

  return [
    "latest.yml",
    "latest-mac.yml",
    "latest-linux.yml",
    basename(macX64Zip),
    basename(macArmZip),
  ];
}

async function main(argv) {
  const [assetsDir, tag] = argv;
  if (!assetsDir || !tag) {
    throw new Error("usage: electron-updater-bridge.mjs <release-assets-dir> <tag>");
  }
  const generated = await buildElectronUpdaterBridge(assetsDir, tag);
  console.log(`electron-updater bridge assets: ${generated.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
