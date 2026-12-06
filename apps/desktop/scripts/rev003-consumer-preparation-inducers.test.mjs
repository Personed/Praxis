import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test("preparation_blocked inducer uses real unprivileged identity and writes no evidence", () => {
  const script = readFileSync(
    join(__dirname, "run-rev003-preparation-blocked-unprivileged.sh"),
    "utf8",
  );
  expect(script).toContain("sudo -n -u nobody");
  expect(script).toContain("! sudo -n true");
  expect(script).toContain('test "$(id -u)" -ne 0');
  expect(script).toContain("XDG_DATA_HOME");
  expect(script).toContain("writes no probe evidence");
  expect(script).not.toContain("artifactIndex");
  expect(script).not.toContain("proof_pass");
});
