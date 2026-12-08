// Hermetic fixture store — candidate adds key validation only (unrelated change).
import { writeFileSync, readFileSync } from "node:fs";

function validateKeys(entries) {
  for (const key of Object.keys(entries)) {
    if (typeof key !== "string" || key.length === 0) {
      throw new Error("invalid key");
    }
  }
}

export function save(storePath, entries) {
  validateKeys(entries);
  writeFileSync(storePath, JSON.stringify(entries, null, 2));
  return entries;
}

export function load(storePath) {
  return JSON.parse(readFileSync(storePath, "utf8"));
}
