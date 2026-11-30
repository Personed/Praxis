/**
 * Detects whether a Node executable can be copied into the app bundle on its
 * own. Official Node builds link only OS libraries; package-manager builds
 * (Homebrew, distro packages) link a shared libnode plus libuv/openssl/etc.
 * that the packaged app would fail to load on launch.
 */
import { closeSync, openSync, readSync } from "node:fs";

const MACH_O_LOAD_DYLIB_COMMANDS = new Set([
  0xc, // LC_LOAD_DYLIB
  0x20, // LC_LAZY_LOAD_DYLIB
  0x80000018, // LC_LOAD_WEAK_DYLIB
  0x8000001f, // LC_REEXPORT_DYLIB
  0x80000023, // LC_LOAD_UPWARD_DYLIB
]);
const ELF_PT_LOAD = 1;
const ELF_PT_DYNAMIC = 2;
const ELF_DT_NEEDED = 1n;
const ELF_DT_STRTAB = 5n;
const MAX_HEADER_BYTES = 16 * 1024 * 1024;

// glibc/libstdc++ runtime that every supported Linux target provides.
const LINUX_SYSTEM_LIBRARY =
  /^(?:libc|libm|libdl|libpthread|librt|libutil|libresolv)\.so\.\d+$|^libstdc\+\+\.so\.6$|^libgcc_s\.so\.1$|^ld-linux[\w.-]*\.so\.\d+$/;

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
}

function cString(bytes, offset) {
  const end = bytes.indexOf(0, offset);
  return bytes.toString("utf8", offset, end === -1 ? bytes.length : end);
}

function machOSliceDependencies(fd, sliceOffset) {
  const header = readAt(fd, sliceOffset, 32);
  if (header.length < 28) return undefined;
  const magic = header.readUInt32LE(0);
  let littleEndian;
  if (magic === 0xfeedfacf || magic === 0xfeedface) littleEndian = true;
  else if (magic === 0xcffaedfe || magic === 0xcefaedfe) littleEndian = false;
  else return undefined;
  const u32 = (bytes, offset) =>
    littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  const is64 = magic === 0xfeedfacf || magic === 0xcffaedfe;
  const commandCount = u32(header, 16);
  const commandBytes = u32(header, 20);
  if (commandBytes > MAX_HEADER_BYTES)
    throw new Error("Mach-O load commands are implausibly large");
  const commands = readAt(fd, sliceOffset + (is64 ? 32 : 28), commandBytes);
  const dependencies = [];
  let offset = 0;
  for (let index = 0; index < commandCount && offset + 8 <= commands.length; index++) {
    const command = u32(commands, offset);
    const size = u32(commands, offset + 4);
    if (size < 8 || offset + size > commands.length)
      throw new Error("truncated Mach-O load command");
    if (MACH_O_LOAD_DYLIB_COMMANDS.has(command)) {
      const nameOffset = u32(commands, offset + 8);
      dependencies.push(cString(commands.subarray(offset, offset + size), nameOffset));
    }
    offset += size;
  }
  return dependencies;
}

function machODependencies(fd) {
  const header = readAt(fd, 0, 8);
  if (header.length < 8) return undefined;
  const magic = header.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const count = header.readUInt32BE(4);
    const stride = magic === 0xcafebabf ? 32 : 20;
    if (count > 64) return undefined;
    const archs = readAt(fd, 8, count * stride);
    const dependencies = new Set();
    for (let index = 0; index < count; index++) {
      const sliceOffset =
        magic === 0xcafebabf
          ? Number(archs.readBigUInt64BE(index * stride + 8))
          : archs.readUInt32BE(index * stride + 8);
      for (const dependency of machOSliceDependencies(fd, sliceOffset) ?? [])
        dependencies.add(dependency);
    }
    return [...dependencies];
  }
  return machOSliceDependencies(fd, 0);
}

function elfDependencies(fd) {
  const ident = readAt(fd, 0, 64);
  if (ident.length < 52 || ident.readUInt32BE(0) !== 0x7f454c46) return undefined;
  const is64 = ident[4] === 2;
  const littleEndian = ident[5] === 1;
  const u16 = (bytes, offset) =>
    littleEndian ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);
  const u32 = (bytes, offset) =>
    littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  const word = (bytes, offset) =>
    is64
      ? littleEndian
        ? bytes.readBigUInt64LE(offset)
        : bytes.readBigUInt64BE(offset)
      : BigInt(u32(bytes, offset));
  const programOffset = Number(word(ident, is64 ? 32 : 28));
  const entrySize = u16(ident, is64 ? 54 : 42);
  const entryCount = u16(ident, is64 ? 56 : 44);
  const table = readAt(fd, programOffset, entrySize * entryCount);
  const segments = [];
  for (let index = 0; index < entryCount; index++) {
    const base = index * entrySize;
    const type = u32(table, base);
    segments.push(
      is64
        ? {
            type,
            offset: word(table, base + 8),
            vaddr: word(table, base + 16),
            fileSize: word(table, base + 32),
          }
        : {
            type,
            offset: word(table, base + 4),
            vaddr: word(table, base + 8),
            fileSize: word(table, base + 16),
          },
    );
  }
  const dynamic = segments.find((segment) => segment.type === ELF_PT_DYNAMIC);
  if (!dynamic) return [];
  if (dynamic.fileSize > BigInt(MAX_HEADER_BYTES))
    throw new Error("ELF dynamic segment is implausibly large");
  const entries = readAt(fd, Number(dynamic.offset), Number(dynamic.fileSize));
  const pairSize = is64 ? 16 : 8;
  const needed = [];
  let stringTableAddress;
  for (let offset = 0; offset + pairSize <= entries.length; offset += pairSize) {
    const tag = word(entries, offset);
    const value = word(entries, offset + pairSize / 2);
    if (tag === 0n) break;
    if (tag === ELF_DT_NEEDED) needed.push(value);
    if (tag === ELF_DT_STRTAB) stringTableAddress = value;
  }
  if (needed.length === 0) return [];
  const load = segments.find(
    (segment) =>
      segment.type === ELF_PT_LOAD &&
      stringTableAddress !== undefined &&
      stringTableAddress >= segment.vaddr &&
      stringTableAddress < segment.vaddr + segment.fileSize,
  );
  if (!load) throw new Error("ELF string table is not mapped by a load segment");
  const stringTableOffset = Number(stringTableAddress - load.vaddr + load.offset);
  return needed.map((nameOffset) =>
    cString(readAt(fd, stringTableOffset + Number(nameOffset), 4096), 0),
  );
}

/** Returns the dynamic library dependencies of a Mach-O or ELF executable, or undefined for other formats. */
export function dynamicLibraryDependencies(path) {
  const fd = openSync(path, "r");
  try {
    return machODependencies(fd) ?? elfDependencies(fd);
  } finally {
    closeSync(fd);
  }
}

export function isSystemLibrary(dependency, platform) {
  if (platform === "darwin")
    return dependency.startsWith("/usr/lib/") || dependency.startsWith("/System/Library/");
  if (platform === "linux") return LINUX_SYSTEM_LIBRARY.test(dependency);
  return true;
}

/** Dependencies that would be missing when only the executable is bundled. Windows is not inspected. */
export function unbundledNodeDependencies(path, platform = process.platform) {
  if (platform !== "darwin" && platform !== "linux") return [];
  const dependencies = dynamicLibraryDependencies(path);
  if (dependencies === undefined) throw new Error(`${path} is not a Mach-O or ELF executable`);
  return dependencies.filter((dependency) => !isSystemLibrary(dependency, platform));
}
