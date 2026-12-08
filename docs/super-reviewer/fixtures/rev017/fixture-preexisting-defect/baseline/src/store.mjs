// Hermetic fixture store — baseline implementation (pre-existing defect).
import { readFileSync, writeFileSync } from "node:fs";

export function save(storePath, entries) {
  writeFileSync(storePath, JSON.stringify(entries, null, 2));
  return entries;
}

export function load(storePath) {
  return JSON.parse(readFileSync(storePath, "utf8"));
}
