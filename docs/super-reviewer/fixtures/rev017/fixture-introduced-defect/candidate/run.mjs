import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const testFile = process.argv[2] ?? "persist.test.mjs";
try {
  execFileSync(process.execPath, [join(here, "test", testFile)], { stdio: "inherit" });
  process.exit(0);
} catch {
  process.exit(1);
}
