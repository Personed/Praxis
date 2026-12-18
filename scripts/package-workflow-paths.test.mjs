import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const releaseWorkflow = readFileSync(
  new URL("../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

test("Tauri release publication is tag-only", () => {
  assert.match(releaseWorkflow, /on:\n {2}push:\n {4}tags: \["v\*\.\*\.\*"\]/);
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

test("Linux signs the final Debian bytes before uploading them", () => {
  const inject = releaseWorkflow.indexOf("postprocess-linux-deb-predepends.mjs");
  const sign = releaseWorkflow.indexOf("sign-linux-deb.mjs");
  const upload = releaseWorkflow.indexOf("uses: actions/upload-artifact");
  assert.ok(inject > 0 && inject < sign && sign < upload);
});

test("manual publication requires the selected version tag and no repair input", () => {
  const condition = [
    "github.event_name == 'push' ||",
    "(github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/tags/v') &&",
    "inputs.release_tag == github.ref_name && !inputs.source_run)",
  ].join(" ");
  for (const job of ["build", "release"]) {
    const block = releaseWorkflow.split(`  ${job}:\n    if: >-`)[1];
    assert.equal(block.split("\n    name:")[0].trim().replace(/\s+/g, " "), condition);
  }
  assert.ok(
    releaseWorkflow.includes(
      '[[ "$GITHUB_REF_NAME" == "v$version" && "$RELEASE_TAG" == "$GITHUB_REF_NAME" ]]',
    ),
  );
  assert.ok(releaseWorkflow.includes("--verify-tag"));
});

test("manual Debian repair cannot start a build or publish a release", () => {
  const repair = releaseWorkflow.split("  repair-deb-signature:")[1];
  assert.match(
    repair,
    /github.event_name == 'workflow_dispatch' && github.ref == 'refs\/heads\/main'/,
  );
  assert.ok(repair.includes("inputs.source_run && !inputs.release_tag"));
  assert.ok(repair.includes('cmp "$original" "published/$file"'));
  assert.ok(repair.includes('cmp "$original.sig" "published/$file.sig"'));
  assert.ok(repair.includes("--repair-stale"));
  assert.ok(repair.includes('gh release upload "$TAG" "published/$DEB.sig" --clobber'));
  assert.doesNotMatch(repair, /gh release create/);
});
