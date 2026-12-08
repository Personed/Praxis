// Hermetic fixture store — merges keys into a JSON file preserving existing data.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

export function save(storePath, entries) {
  let current = {};
  if (existsSync(storePath)) {
    current = JSON.parse(readFileSync(storePath, "utf8"));
  }
  const merged = mergeEntries(current, entries);
  const tmpPath = storePath + ".tmp";
  writeFileSync(tmpPath, JSON.stringify(merged, null, 2));
  renameSync(tmpPath, storePath);
  return merged;
}

export function mergeEntries(current, entries) {
  return { ...current, ...entries };
}

export function load(storePath) {
  return JSON.parse(readFileSync(storePath, "utf8"));
}
