import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const repo = "https://github.com/Personed/Praxis";
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
for (const locale of ["", "pt-br/"]) {
  for (const page of ["index", "download", "privacy", "terms"]) {
    test(`Praxis release links in ${locale}${page}`, () => {
      const html = read(`apps/site/${locale}${page}.html`);
      assert.ok(html.includes(`href="${repo}"`));
      assert.doesNotMatch(html, /github\.com\/Stoltembergg\/modus/i);
      if (page === "index" || page === "download") {
        assert.match(html, /Linux x86_64/);
        assert.match(html, /AppImage/);
        assert.match(html, /\.deb/);
        assert.doesNotMatch(html, /macOS|Windows/);
        const targets = [...html.matchAll(/<a class="button[^"]*" href="([^"]+)"/g)].map(
          (m) => m[1],
        );
        assert.deepEqual(targets, [repo + "/releases/latest"]);
      }
    });
  }
}
test("desktop homepage, updater, docs and downloads agree on repository", () => {
  assert.equal(JSON.parse(read("apps/desktop/package.json")).homepage, repo);
  assert.deepEqual(
    JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).plugins.updater.endpoints,
    [repo + "/releases/latest/download/latest.json"],
  );
  for (const file of ["README.md", "SECURITY.md", "CONTRIBUTING.md"]) {
    assert.ok(read(file).includes(repo));
    assert.doesNotMatch(read(file), /github\.com\/Stoltembergg\/modus/i);
  }
});
