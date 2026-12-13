#!/usr/bin/env node
/**
 * Deterministic .deb post-processing: inject `Pre-Depends: apparmor` into the
 * control member of every bundled .deb.
 *
 * Why this exists — do NOT remove as an "optimization": the maintainer
 * `preinst` script probes `apparmor_parser` capability when the kernel
 * factually mediates unprivileged user namespaces. Debian Policy only orders
 * package CONFIGURATION for `Depends`; a `preinst` may not rely on it. Within
 * a single apt transaction on a minimal host, apparmor could otherwise be
 * unpacked after modus's preinst runs, making the preinst fail unduly even
 * though apparmor would be installed in the same transaction. `Pre-Depends`
 * is the only field that orders installation before preinst. Tauri's
 * DebConfig does not expose the field, so the control member is rewritten
 * here, deterministically in the build/release pipeline — never manually.
 *
 * Fail-closed contract: any malformed input, rewrite ambiguity or failed
 * verification restores the original bytes and exits non-zero, so the build
 * fails instead of shipping a corrupted or unverifiable package. The data
 * payload archive is never touched and every control member except the
 * `control` file must remain byte-identical — verified comparatively after
 * rewriting.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const AR_MAGIC = Buffer.from("!<arch>\n");

export function readAr(buffer) {
  if (buffer.subarray(0, 8).compare(AR_MAGIC) !== 0) {
    throw new Error("not an ar archive: bad magic");
  }
  const members = [];
  let offset = 8;
  while (offset < buffer.length) {
    const header = buffer.subarray(offset, offset + 60).toString("latin1");
    if (header.length < 60) throw new Error("truncated ar header");
    const name = header.slice(0, 16).trim().replace(/\/$/, "");
    const size = Number.parseInt(header.slice(48, 58).trim(), 10);
    if (!Number.isFinite(size) || size < 0) throw new Error(`invalid ar member size for ${name}`);
    const dataStart = offset + 60;
    const data = buffer.subarray(dataStart, dataStart + size);
    members.push({ name, data: Buffer.from(data) });
    offset = dataStart + size + (size % 2);
  }
  return members;
}

export function writeAr(members) {
  const chunks = [Buffer.from(AR_MAGIC)];
  for (const member of members) {
    if (/[\s]/.test(member.name) || member.name.length > 15) {
      throw new Error(`ar member name unsupported for deterministic writing: ${member.name}`);
    }
    const header = Buffer.alloc(60, 0x20);
    header.write(`${member.name}/`, 0, "latin1");
    header.write("0", 16, "latin1"); // mtime — deterministic
    header.write("0", 28, "latin1"); // uid — deterministic
    header.write("0", 34, "latin1"); // gid — deterministic
    header.write("100644", 40, "latin1"); // mode — deterministic regular file
    header.write(String(member.data.length), 48, "latin1");
    header.write("`", 58, "latin1");
    header[59] = 0x0a;
    chunks.push(header, member.data);
    if (member.data.length % 2 === 1) chunks.push(Buffer.from("\n"));
  }
  return Buffer.concat(chunks);
}

function untar(archiveBuffer, directory) {
  mkdirSync(directory, { recursive: true });
  const archivePath = join(directory, ".archive.tar");
  writeFileSync(archivePath, archiveBuffer);
  execFileSync("tar", ["-xf", archivePath, "-C", directory], { stdio: "pipe" });
  rmSync(archivePath);
}

/** Minimal deterministic ustar writer: sorted member order, zeroed
 * ownership/mtime. Control archive members are small regular files with short
 * names, so a pure-JS writer is exact and removes any GNU/BSD tar variance
 * from the pipeline. Fail-closed on anything outside the ustar envelope. */
function writeUstar(entries) {
  const chunks = [];
  for (const entry of entries) {
    if (entry.name.length > 99) {
      throw new Error(`ustar member name too long: ${entry.name}`);
    }
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, "latin1");
    header.write(entry.mode.toString(8).padStart(7, "0"), 100, "latin1");
    header.write("0000000", 108, "latin1"); // uid 0 — deterministic
    header.write("0000000", 116, "latin1"); // gid 0 — deterministic
    header.write(entry.data.length.toString(8).padStart(11, "0"), 124, "latin1");
    header.write("00000000000", 136, "latin1"); // mtime 0 — deterministic
    header[156] = 0x30; // typeflag '0' regular file
    header.write("ustar", 257, "latin1");
    header.write("00", 263, "latin1");
    let checksum = 0;
    for (let index = 0; index < 148; index += 1) checksum += header[index];
    checksum += 8 * 0x20; // checksum field itself counts as spaces
    for (let index = 156; index < 512; index += 1) checksum += header[index];
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    chunks.push(header, entry.data);
    const padding = (512 - (entry.data.length % 512)) % 512;
    if (padding > 0) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function retar(directory, memberNames) {
  const entries = [...memberNames].sort().map((name) => {
    const path = join(directory, name);
    const stats = statSync(path);
    if (!stats.isFile()) {
      throw new Error(`control archive member is not a regular file: ${name}`);
    }
    // Maintainer scripts must stay executable; everything else is 0644.
    const mode = (stats.mode & 0o111) !== 0 ? 0o100755 : 0o100644;
    return { name, mode: mode & 0o7777, data: readFileSync(path) };
  });
  return writeUstar(entries);
}

function decompressControl(buffer, extension) {
  const compressed = join(mkdtempSync(join(tmpdir(), "deb-control-")), `control.tar.${extension}`);
  writeFileSync(compressed, buffer);
  if (extension === "gz") {
    return execFileSync("gzip", ["-dc", compressed]);
  }
  if (extension === "xz") {
    return execFileSync("xz", ["-dc", compressed]);
  }
  if (extension === "zst") {
    return execFileSync("zstd", ["-dc", compressed]);
  }
  if (extension === "tar") {
    return buffer;
  }
  throw new Error(`unsupported control archive compression: ${extension}`);
}

function compressControl(buffer, extension) {
  if (extension === "gz") {
    const input = join(mkdtempSync(join(tmpdir(), "deb-control-")), "control.tar");
    writeFileSync(input, buffer);
    // -n: no name/timestamp embedded — deterministic gzip bytes.
    return execFileSync("gzip", ["-nc", input]);
  }
  if (extension === "xz") {
    const input = join(mkdtempSync(join(tmpdir(), "deb-control-")), "control.tar");
    writeFileSync(input, buffer);
    return execFileSync("xz", ["-zc", input]);
  }
  if (extension === "zst") {
    const input = join(mkdtempSync(join(tmpdir(), "deb-control-")), "control.tar");
    writeFileSync(input, buffer);
    return execFileSync("zstd", ["-q", "-c", input]);
  }
  if (extension === "tar") {
    return buffer;
  }
  throw new Error(`unsupported control archive compression: ${extension}`);
}

function rewriteControlContent(content) {
  if (/^Pre-Depends:/m.test(content)) {
    if (/^Pre-Depends:.*\bapparmor\b/m.test(content)) {
      return { content, changed: false };
    }
    throw new Error("control already has a Pre-Depends field without apparmor; refusing to guess");
  }
  const lines = content.split("\n");
  const dependsIndex = lines.findIndex((line) => line.startsWith("Depends:"));
  const injected = "Pre-Depends: apparmor";
  if (dependsIndex >= 0) {
    lines.splice(dependsIndex, 0, injected);
  } else {
    if (lines[lines.length - 1] === "") lines.pop();
    lines.push(injected, "");
  }
  return { content: lines.join("\n"), changed: true };
}

function verifyControlWellFormed(content) {
  for (const line of content.split("\n")) {
    if (line === "") continue;
    if (/^[ \t]/.test(line)) continue; // continuation line
    if (!/^[A-Za-z][A-Za-z0-9-]*:/.test(line)) {
      throw new Error(`rewritten control has malformed field line: ${line}`);
    }
  }
  if (!/^Package:/m.test(content)) throw new Error("rewritten control lost the Package field");
  if (!/^Pre-Depends:.*\bapparmor\b/m.test(content)) {
    throw new Error("rewritten control lacks the injected Pre-Depends field");
  }
}

/**
 * Rewrites one .deb in place. Returns a report with per-member verification
 * facts. Exported for tests.
 */
export function injectPreDepends(debPath) {
  const originalBytes = readFileSync(debPath);
  const members = readAr(originalBytes);
  const controlMember = members.find((member) => /^control\.tar(\..+)?$/.test(member.name));
  const dataMember = members.find((member) => /^data\.tar(\..+)?$/.test(member.name));
  if (!controlMember || !dataMember) {
    throw new Error(`deb lacks control/data archives: ${debPath}`);
  }
  const extension = controlMember.name.includes(".") ? controlMember.name.split(".").pop() : "tar";
  const work = mkdtempSync(join(tmpdir(), "deb-predepends-"));
  try {
    const controlTar = decompressControl(controlMember.data, extension);
    const controlDir = join(work, "control");
    untar(controlTar, controlDir);
    const controlFilePath = join(controlDir, "control");
    if (!existsSync(controlFilePath)) {
      throw new Error("control archive lacks the control file");
    }
    const originalControl = readFileSync(controlFilePath, "utf8");
    const { content: rewrittenControl, changed } = rewriteControlContent(originalControl);
    if (!changed) {
      return { debPath, changed: false, verified: true, reason: "Pre-Depends already present" };
    }
    verifyControlWellFormed(rewrittenControl);
    writeFileSync(controlFilePath, rewrittenControl);

    const memberNames = readdirSync(controlDir)
      .filter((name) => !name.startsWith("."))
      .sort();
    const newControlTar = retar(controlDir, memberNames);
    const newControlCompressed = compressControl(newControlTar, extension);

    const rewrittenMembers = members.map((member) =>
      member.name === controlMember.name
        ? { name: member.name, data: newControlCompressed }
        : member,
    );
    const rewrittenBytes = writeAr(rewrittenMembers);

    // Comparative verification: parse the rewritten archive back and require
    // byte-identical payload plus byte-identical control members except the
    // control file itself.
    const rewrittenParsed = readAr(rewrittenBytes);
    const rewrittenData = rewrittenParsed.find((member) => member.name === dataMember.name);
    if (rewrittenData?.data.compare(dataMember.data) !== 0) {
      throw new Error("verification failed: data payload archive differs after rewrite");
    }
    const rewrittenControlMember = rewrittenParsed.find(
      (member) => member.name === controlMember.name,
    );
    const rewrittenControlTar = decompressControl(rewrittenControlMember.data, extension);
    const verifyDir = join(work, "verify");
    untar(rewrittenControlTar, verifyDir);
    for (const name of memberNames) {
      if (name === "control") continue;
      const before = readFileSync(join(controlDir, name));
      const after = readFileSync(join(verifyDir, name));
      if (before.compare(after) !== 0) {
        throw new Error(`verification failed: control member ${name} differs after rewrite`);
      }
    }
    const finalControl = readFileSync(join(verifyDir, "control"), "utf8");
    verifyControlWellFormed(finalControl);
    const expectedControl = rewriteControlContent(originalControl).content;
    if (finalControl !== expectedControl) {
      throw new Error("verification failed: control content diverges from the intended rewrite");
    }

    const temporary = `${debPath}.rewrite-${process.pid}`;
    writeFileSync(temporary, rewrittenBytes);
    chmodSync(temporary, statSync(debPath).mode);
    renameSync(temporary, debPath);
    return {
      debPath,
      changed: true,
      verified: true,
      controlField: "Pre-Depends: apparmor",
      sizeBefore: originalBytes.length,
      sizeAfter: rewrittenBytes.length,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function findDebs() {
  // The Cargo workspace target directory lives at the REPOSITORY root, not in
  // apps/desktop — derive it from this script's fixed location
  // (apps/desktop/scripts → ../../..) so the npm `postbuild:tauri` lifecycle,
  // which runs with cwd=apps/desktop, still finds the bundled .deb.
  const repoRootTarget = fileURLToPath(new URL("../../../target", import.meta.url));
  const roots = [repoRootTarget, "target"];
  const found = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "deb" && dir.endsWith("bundle")) {
          for (const file of readdirSync(path)) {
            if (file.endsWith(".deb")) found.push(join(path, file));
          }
        } else if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
          walk(path);
        }
      }
    }
  };
  for (const root of roots) walk(root);
  return [...new Set(found.map((path) => resolve(path)))];
}

function main() {
  const args = process.argv.slice(2);
  const debs = args.length > 0 ? args : findDebs();
  if (debs.length === 0) {
    // No-op by design: this script is wired into `postbuild:tauri`, which runs
    // on every platform (macOS/Windows builds produce no .deb). Workflow steps
    // that require a rewritten .deb assert its existence themselves.
    console.log("postprocess-linux-deb-predepends: no .deb found; nothing to do");
    return;
  }
  for (const deb of debs) {
    const report = injectPreDepends(deb);
    console.log(
      `predepends-inject file=${basename(deb)} changed=${report.changed} verified=${report.verified}`,
    );
  }
}

if (process.argv[1] && basename(process.argv[1]) === "postprocess-linux-deb-predepends.mjs") {
  main();
}
