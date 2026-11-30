import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps the previous diff preview visible while a refresh refetches it", () => {
  const source = readFileSync(new URL("./FileDiffPreview.tsx", import.meta.url), "utf8");

  expect(source).toContain("previewCacheVersion += 1");
  expect(source).toContain("entry.version !== previewCacheVersion");
  expect(source).toContain("value: cached?.value");
  expect(source).not.toContain("previewCache.clear()");
});
