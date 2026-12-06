import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/kiri-rev003-temporal-assurance.yml", import.meta.url),
  "utf8",
);

test("temporal assurance workflow records one productive observation per run", () => {
  expect(workflow).toContain("schedule:");
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("observe-linux-x64:");
  expect(workflow.match(/Execute one productive RuntimeManager observation/g)).toHaveLength(1);
  expect(workflow).toContain("--run-id gh-");
  expect(workflow).toContain("github.run_id");
  expect(workflow).not.toContain("productive-run-2");
  expect(workflow).not.toContain("productive-run-3");
});

test("temporal workflow is fail-closed and cannot self-certify or push to main", () => {
  expect(workflow).toContain("--harness-exit");
  expect(workflow).toContain("--validator-exit");
  expect(workflow).toContain("rev003-temporal-observation");
  expect(workflow).toContain("rev003-temporal-scoreboard");
  expect(workflow).toContain("Install host-side ffprobe for artifact revalidation");
  expect(workflow).not.toContain("git push");
  expect(workflow).not.toContain("rev003Homologated: true");
  expect(workflow).not.toContain("productWideReady: true");
});
