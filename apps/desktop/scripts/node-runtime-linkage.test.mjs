import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  dynamicLibraryDependencies,
  isSystemLibrary,
  unbundledNodeDependencies,
} from "./node-runtime-linkage.mjs";

const dir = mkdtempSync(join(tmpdir(), "modus-node-linkage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function writeFixture(name, bytes) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

function machO(dylibs) {
  const commands = dylibs.map((name) => {
    const size = Math.ceil((24 + Buffer.byteLength(name) + 1) / 8) * 8;
    const command = Buffer.alloc(size);
    command.writeUInt32LE(0xc, 0);
    command.writeUInt32LE(size, 4);
    command.writeUInt32LE(24, 8);
    command.write(name, 24);
    return command;
  });
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(0x0100000c, 4);
  header.writeUInt32LE(2, 12);
  header.writeUInt32LE(commands.length, 16);
  header.writeUInt32LE(Buffer.concat(commands).length, 20);
  return Buffer.concat([header, ...commands]);
}

function fatMachO(slice) {
  const header = Buffer.alloc(4096);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(1, 4);
  header.writeUInt32BE(0x0100000c, 8);
  header.writeUInt32BE(4096, 16);
  header.writeUInt32BE(slice.length, 20);
  return Buffer.concat([header, slice]);
}

function elf64(needed) {
  const strings = Buffer.from(`\0${needed.join("\0")}\0`);
  const stringOffset = 64 + 2 * 56;
  const dynamicOffset = Math.ceil((stringOffset + strings.length) / 8) * 8;
  let nameOffset = 1;
  const entries = needed.map((name) => {
    const entry = [1n, BigInt(nameOffset)];
    nameOffset += Buffer.byteLength(name) + 1;
    return entry;
  });
  entries.push([5n, 0x400000n + BigInt(stringOffset)], [0n, 0n]);
  const file = Buffer.alloc(dynamicOffset + entries.length * 16);
  file.writeUInt32BE(0x7f454c46, 0);
  file[4] = 2;
  file[5] = 1;
  file[6] = 1;
  file.writeUInt16LE(2, 16);
  file.writeUInt16LE(62, 18);
  file.writeBigUInt64LE(64n, 32);
  file.writeUInt16LE(56, 54);
  file.writeUInt16LE(2, 56);
  const segment = (index, type, offset, vaddr, size) => {
    const base = 64 + index * 56;
    file.writeUInt32LE(type, base);
    file.writeBigUInt64LE(BigInt(offset), base + 8);
    file.writeBigUInt64LE(BigInt(vaddr), base + 16);
    file.writeBigUInt64LE(BigInt(size), base + 32);
    file.writeBigUInt64LE(BigInt(size), base + 40);
  };
  segment(0, 1, 0, 0x400000, file.length);
  segment(1, 2, dynamicOffset, 0x400000 + dynamicOffset, entries.length * 16);
  strings.copy(file, stringOffset);
  entries.forEach(([tag, value], index) => {
    file.writeBigUInt64LE(tag, dynamicOffset + index * 16);
    file.writeBigUInt64LE(value, dynamicOffset + index * 16 + 8);
  });
  return file;
}

describe("bundled Node runtime linkage", () => {
  const homebrew = [
    "@rpath/libnode.137.dylib",
    "/opt/homebrew/opt/libuv/lib/libuv.1.dylib",
    "/usr/lib/libSystem.B.dylib",
  ];
  const official = [
    "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
    "/usr/lib/libc++.1.dylib",
    "/usr/lib/libSystem.B.dylib",
  ];

  it("rejects a Homebrew-style Node that links a shared libnode", () => {
    const path = writeFixture("homebrew-node", machO(homebrew));
    expect(dynamicLibraryDependencies(path)).toEqual(homebrew);
    expect(unbundledNodeDependencies(path, "darwin")).toEqual(homebrew.slice(0, 2));
  });

  it("accepts an official Node that links only macOS system libraries, including universal binaries", () => {
    expect(
      unbundledNodeDependencies(writeFixture("official-node", machO(official)), "darwin"),
    ).toEqual([]);
    const fat = writeFixture("fat-node", fatMachO(machO(homebrew)));
    expect(unbundledNodeDependencies(fat, "darwin")).toEqual(homebrew.slice(0, 2));
  });

  it("reads ELF DT_NEEDED entries and rejects distro shared libnode builds", () => {
    const path = writeFixture(
      "distro-node",
      elf64(["libnode.so.127", "libc.so.6", "libstdc++.so.6"]),
    );
    expect(dynamicLibraryDependencies(path)).toEqual([
      "libnode.so.127",
      "libc.so.6",
      "libstdc++.so.6",
    ]);
    expect(unbundledNodeDependencies(path, "linux")).toEqual(["libnode.so.127"]);
    const officialLinux = [
      "libdl.so.2",
      "libstdc++.so.6",
      "libm.so.6",
      "libgcc_s.so.1",
      "libpthread.so.0",
      "libc.so.6",
      "ld-linux-x86-64.so.2",
      "ld-linux-aarch64.so.1",
    ];
    expect(officialLinux.filter((name) => !isSystemLibrary(name, "linux"))).toEqual([]);
  });

  it("fails closed on unknown formats and skips Windows", () => {
    const text = writeFixture("not-a-binary", "#!/bin/sh\n");
    expect(() => unbundledNodeDependencies(text, "darwin")).toThrow(
      "is not a Mach-O or ELF executable",
    );
    expect(unbundledNodeDependencies(text, "win32")).toEqual([]);
  });

  it("inspects the running Node executable", () => {
    if (process.platform === "darwin" || process.platform === "linux") {
      expect(Array.isArray(dynamicLibraryDependencies(process.execPath))).toBe(true);
    }
  });

  it("is enforced by the bundle staging script before Node is copied", () => {
    const stage = readFileSync(new URL("./stage-bundle-bin.mjs", import.meta.url), "utf8");
    expect(stage).toContain("unbundledNodeDependencies(nodeRuntime)");
    expect(stage).toContain("MODUS_BUNDLE_NODE");
    expect(stage.indexOf("unbundledNodeDependencies(nodeRuntime)")).toBeLessThan(
      stage.indexOf("mkdirSync(OUT"),
    );
  });
});
