import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildElectronUpdaterBridge, createMacUpdaterZip } from "./electron-updater-bridge.mjs";

const version = "0.1.22";

type UpdateInfoYaml = {
  version: string;
  path: string;
  sha512: string;
  files: Array<{ url: string; sha512: string; size: number }>;
};

function sha512Base64(path: string): string {
  return createHash("sha512").update(readFileSync(path)).digest("base64");
}

function writeFakeAssets(dir: string) {
  for (const name of [
    `Modus_${version}_x64-setup.exe`,
    `Modus_${version}_amd64.AppImage`,
    `Modus_${version}_amd64.deb`,
    `Modus_${version}_x64.dmg`,
    `Modus_${version}_aarch64.dmg`,
  ]) {
    writeFileSync(join(dir, name), `fake ${name}`);
  }
  for (const name of [
    `Modus_${version}_x64-setup.exe.sig`,
    `Modus_${version}_amd64.AppImage.sig`,
    `Modus_${version}_x86_64.app.tar.gz.sig`,
    `Modus_${version}_aarch64.app.tar.gz.sig`,
  ]) {
    writeFileSync(join(dir, name), "fake signature");
  }
}

function writeFakeAppTar(dir: string, tauriArch: "x86_64" | "aarch64") {
  const source = mkdtempSync(join(tmpdir(), "modus-fake-app-source-"));
  const app = join(source, "Modus.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    `<plist><dict>
      <key>CFBundleIdentifier</key><string>dev.modus.desktop</string>
      <key>CFBundleShortVersionString</key><string>${version}</string>
      <key>CFBundleExecutable</key><string>Modus</string>
    </dict></plist>`,
  );
  const executable = join(app, "Contents", "MacOS", "Modus");
  writeFileSync(executable, "binary");
  chmodSync(executable, 0o755);
  symlinkSync("Modus", join(app, "Contents", "MacOS", "Modus-link"));
  const tarPath = join(dir, `Modus_${version}_${tauriArch}.app.tar.gz`);
  execFileSync("tar", ["-czf", tarPath, "-C", source, "Modus.app"]);
  rmSync(source, { recursive: true, force: true });
  return tarPath;
}

describe("electron-updater bridge", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "modus-electron-bridge-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("repackages Tauri app archives as electron-updater mac zips", () => {
    const tarPath = writeFakeAppTar(dir, "x86_64");
    const outPath = join(dir, "Modus-0.1.22-mac-x64.zip");
    createMacUpdaterZip({ tarPath, outPath });
    const listing = execFileSync("unzip", ["-Z1", outPath], { encoding: "utf8" });
    expect(listing).toContain("Modus.app/Contents/Info.plist");
    expect(listing).toContain("Modus.app/Contents/MacOS/Modus");
    expect(listing).toContain("Modus.app/Contents/MacOS/Modus-link");
  });

  it("writes platform metadata pointing at staged compatible artifacts", async () => {
    writeFakeAssets(dir);
    writeFakeAppTar(dir, "x86_64");
    writeFakeAppTar(dir, "aarch64");

    const generated = await buildElectronUpdaterBridge(dir, `v${version}`);
    expect(generated).toEqual([
      "latest.yml",
      "latest-mac.yml",
      "latest-linux.yml",
      `Modus-${version}-mac-x64.zip`,
      `Modus-${version}-mac-arm64.zip`,
    ]);

    const windows = load(readFileSync(join(dir, "latest.yml"), "utf8")) as UpdateInfoYaml;
    expect(windows.version).toBe(version);
    expect(windows.path).toBe(`Modus_${version}_x64-setup.exe`);
    expect(windows.files).toEqual([
      {
        url: `Modus_${version}_x64-setup.exe`,
        sha512: sha512Base64(join(dir, `Modus_${version}_x64-setup.exe`)),
        size: `fake Modus_${version}_x64-setup.exe`.length,
      },
    ]);

    const mac = load(readFileSync(join(dir, "latest-mac.yml"), "utf8")) as UpdateInfoYaml;
    expect(mac.files.map((file) => file.url)).toEqual([
      `Modus-${version}-mac-x64.zip`,
      `Modus-${version}-mac-arm64.zip`,
      `Modus_${version}_x64.dmg`,
      `Modus_${version}_aarch64.dmg`,
    ]);
    expect(mac.path).toBe(`Modus-${version}-mac-x64.zip`);
    expect(mac.sha512).toBe(sha512Base64(join(dir, `Modus-${version}-mac-x64.zip`)));

    const linux = load(readFileSync(join(dir, "latest-linux.yml"), "utf8")) as UpdateInfoYaml;
    expect(linux.files.map((file) => file.url)).toEqual([
      `Modus_${version}_amd64.AppImage`,
      `Modus_${version}_amd64.deb`,
    ]);
    expect(linux.path).toBe(`Modus_${version}_amd64.AppImage`);
  });

  it("accepts a relative assets directory path", async () => {
    writeFakeAssets(dir);
    writeFakeAppTar(dir, "x86_64");
    writeFakeAppTar(dir, "aarch64");

    const cwd = process.cwd();
    process.chdir(dirname(dir));
    try {
      await buildElectronUpdaterBridge(basename(dir), `v${version}`);
    } finally {
      process.chdir(cwd);
    }
    expect(readFileSync(join(dir, "latest-mac.yml"), "utf8")).toContain(
      `Modus-${version}-mac-x64.zip`,
    );
  });

  it("fails instead of publishing metadata for a missing platform artifact", async () => {
    writeFakeAssets(dir);
    writeFakeAppTar(dir, "x86_64");
    writeFakeAppTar(dir, "aarch64");
    rmSync(join(dir, `Modus_${version}_x64-setup.exe`));
    await expect(buildElectronUpdaterBridge(dir, `v${version}`)).rejects.toThrow(
      /Windows NSIS setup artifact/,
    );
  });

  it("keeps platform compatibility packaging configured", () => {
    const configPath = fileURLToPath(new URL("../../src-tauri/tauri.conf.json", import.meta.url));
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    expect(config.bundle.windows.nsis.installerHooks).toBe("./nsis/electron-migration.nsh");
    expect(config.bundle.macOS.signingIdentity).toBe("-");

    const hookPath = fileURLToPath(
      new URL("../../src-tauri/nsis/electron-migration.nsh", import.meta.url),
    );
    const hook = readFileSync(hookPath, "utf8");
    expect(hook).toContain('"--force-run"');
    expect(hook).toContain("c3f4e9e1-0c0f-562d-b301-a44ff0907019");
    expect(hook).toContain("$LOCALAPPDATA\\Programs\\@modusdesktop");
    expect(hook).toContain('Delete /REBOOTOK "$INSTDIR\\Uninstall Modus.exe"');
    expect(hook).not.toContain('Delete /REBOOTOK "$INSTDIR\\Modus.exe"');
    for (const artifact of [
      "chrome_100_percent.pak",
      "chrome_200_percent.pak",
      "resources.pak",
      "icudtl.dat",
      "snapshot_blob.bin",
      "v8_context_snapshot.bin",
      "d3dcompiler_47.dll",
      "dxcompiler.dll",
      "dxil.dll",
      "ffmpeg.dll",
      "vulkan-1.dll",
      "vk_swiftshader.dll",
      "vk_swiftshader_icd.json",
      "LICENSES.chromium.html",
      "version",
    ]) {
      expect(hook).toContain(`Delete /REBOOTOK "$INSTDIR\\${artifact}"`);
    }
    for (const artifact of [
      "app.asar",
      "default_app.asar",
      "app-update.yml",
      "elevate.exe",
      "icon.png",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ]) {
      expect(hook).toContain(`Delete /REBOOTOK "$INSTDIR\\resources\\${artifact}"`);
    }
    for (const directory of ["locales", "swiftshader"]) {
      expect(hook).toContain(`RMDir /r /REBOOTOK "$INSTDIR\\${directory}"`);
    }
    for (const directory of ["app.asar.unpacked", "app", "bin", "skills", "licenses"]) {
      expect(hook).toContain(`RMDir /r /REBOOTOK "$INSTDIR\\resources\\${directory}"`);
    }
    expect(hook).toContain('RMDir "$INSTDIR\\resources"');
    expect(hook).toContain(
      'DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\c3f4e9e1-0c0f-562d-b301-a44ff0907019"',
    );
    expect(hook).toContain("nsis_tauri_utils::RunAsUser");
  });
});
