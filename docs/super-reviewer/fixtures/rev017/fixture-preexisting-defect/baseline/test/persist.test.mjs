import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load, save } from "../src/store.mjs";

const dir = mkdtempSync(join(tmpdir(), "rev017-"));
const storePath = join(dir, "store.json");
save(storePath, { alpha: 1 });
save(storePath, { beta: 2 });
const final = load(storePath);
rmSync(dir, { recursive: true, force: true });

if (final.alpha === 1 && final.beta === 2) {
  console.log("PASS: sibling keys preserved across saves");
  process.exit(0);
}
console.error("FAIL: persistence regression — sibling key lost across saves");
process.exit(1);
