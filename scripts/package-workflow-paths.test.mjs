import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const releaseWorkflow = readFileSync(
  new URL("../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

test("Tauri release publication is tag-only", () => {
  assert.match(releaseWorkflow, /on:\n  push:\n    tags: \["v\*\.\*\.\*"\]/);
  assert.doesNotMatch(releaseWorkflow, /pull_request:/);
  assert.match(releaseWorkflow, /gh release create/);
});

test("Tauri release builds every desktop platform before publishing", () => {
  for (const fragment of [
    "macos-15",
    "macos-15-intel",
    "windows-latest",
    "ubuntu-24.04",
    "npm --workspace @modus/desktop run build",
    "stage-bundle-bin.mjs",
    "tauri build",
    "kernel.apparmor_restrict_unprivileged_userns=0",
    "Delegate=cpu io memory pids",
    "needs: build",
  ]) {
    assert.match(releaseWorkflow, new RegExp(fragment.replaceAll(".", "\\.")));
  }
});

test("Tauri updater artifacts and signing secrets stay wired", () => {
  assert.match(releaseWorkflow, /TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(releaseWorkflow, /TAURI_SIGNING_PRIVATE_KEY_PASSWORD/);
  assert.match(releaseWorkflow, /latest-json\.mjs/);
  assert.match(releaseWorkflow, /dist\/release-assets\//);
  const matrixRustTarget = "$" + "{{ matrix.rust_target }}";
  assert.ok(releaseWorkflow.includes(`target/${matrixRustTarget}/release/bundle/**/*.sig`));
});
