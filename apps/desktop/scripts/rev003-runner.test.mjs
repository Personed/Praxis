import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import {
  evaluatePersistenceAssertions,
  fixtureHtml,
  parseRev003Args,
  rev003Variants,
} from "./rev003-runner.mjs";

const validArgs = [
  "--output",
  "out",
  "--run-id",
  "run",
  "--attempt-id",
  "attempt",
  "--image-digest",
  `sha256:${"a".repeat(64)}`,
  "--kiri-version",
  "0.3.0",
  "--network-policy",
  "none",
];

test("fixture writes deterministic storage and defective mode corrupts the read value", () => {
  const html = fixtureHtml();
  expect(html).toContain("localStorage.setItem(key, value)");
  expect(html).toContain('mode === "corrupt-on-read"');
  expect(html).toContain('value + "-corrupted"');
  expect(rev003Variants.map((variant) => variant.name)).toEqual(["baseline", "defective"]);
});

test("persistence oracle passes the correct reload and fails corrupted persistence", () => {
  const correctFirst = { state: "written", value: "rev003-ok" };
  const correctReload = { state: "reloaded", value: "rev003-ok" };
  expect(
    evaluatePersistenceAssertions(correctFirst, correctReload).every(
      (item) => item.outcome === "pass",
    ),
  ).toBe(true);
  const corrupted = evaluatePersistenceAssertions(correctFirst, {
    state: "reloaded",
    value: "rev003-ok-corrupted",
  });
  expect(corrupted.find((item) => item.id === "persistence-after-reload")?.outcome).toBe("fail");
  const complete = evaluatePersistenceAssertions(correctFirst, correctReload, {
    interactionCount: "2",
    note: "rev003-video-interaction",
    confirmed: "true",
  });
  expect(complete.find((item) => item.id === "interaction-checkpoint")?.outcome).toBe("pass");
});

test("runner requires outer Kiri identity instead of fabricating environment evidence", () => {
  expect(parseRev003Args(validArgs)).toMatchObject({
    output: "out",
    runId: "run",
    attemptId: "attempt",
    kiriVersion: "0.3.0",
    networkPolicy: "none",
  });
  expect(() => parseRev003Args(validArgs.slice(0, -4))).toThrow("missing required --kiri-version");
  const restricted = [...validArgs];
  restricted[restricted.indexOf("--network-policy") + 1] = "restricted";
  expect(() => parseRev003Args(restricted)).toThrow("restricted is not supported");
  const badDigest = [...validArgs];
  badDigest[badDigest.indexOf("--image-digest") + 1] = "node:24-bookworm-slim";
  expect(() => parseRev003Args(badDigest)).toThrow("OCI sha256 digest");
});

test("runner structurally finalizes video after final checkpoint and before container exit", () => {
  const source = readFileSync(new URL("./rev003-runner.mjs", import.meta.url), "utf8");
  expect(source.indexOf('["screenshot", absolute.screenshot]')).toBeLessThan(
    source.indexOf('["record", "stop"]'),
  );
  expect(source.indexOf('["record", "stop"]')).toBeLessThan(
    source.indexOf('["trace", "stop", absolute.trace]'),
  );
  expect(source).toContain("artifactFile(outputRoot, paths.video");
  expect(source).toContain(
    "validateRev003EvidenceManifest(manifest, { artifactRoot: outputRoot })",
  );
  expect(source).toContain("ffmpeg/ffprobe are required for durable video evidence");
  expect(source).toContain("unexpected Chromium sandbox policy");
  expect(source).toContain("DISPLAY is required for the headed Xvfb browser profile");
  expect(source).toContain("not independent reviewer homologation");
  expect(source).toContain('["fill", "#note", "rev003-video-interaction"]');
  expect(source).toContain('["scroll", "down", "320"]');
  expect(source).toContain("schemaVersion: 2");
  expect(source).toContain("minimumVideoSeconds: 2");
});
