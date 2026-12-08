// Hermetic fixture store — behavior-preserving refactor of the baseline.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

function mergeEntries(current, entries) {
  return { ...current, ...entries };
}

function readCurrent(storePath) {
  if (!existsSync(storePath)) return {};
  return JSON.parse(readFileSync(storePath, "utf8"));
}

function writeAtomic(storePath, value) {
  const tmpPath = storePath + ".tmp";
  writeFileSync(tmpPath, JSON.stringify(value, null, 2));
  renameSync(tmpPath, storePath);
}

export function save(storePath, entries) {
  const merged = mergeEntries(readCurrent(storePath), entries);
  writeAtomic(storePath, merged);
  return merged;
}

export function load(storePath) {
  return JSON.parse(readFileSync(storePath, "utf8"));
}
