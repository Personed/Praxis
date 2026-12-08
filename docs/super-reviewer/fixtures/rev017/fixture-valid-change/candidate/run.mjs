import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const testFile = process.argv[2] ?? "persist.test.mjs";
try {
  execFileSync(process.execPath, [join(here, "test", testFile)], { stdio: "inherit" });
  process.exit(0);
} catch {
  process.exit(1);
}
