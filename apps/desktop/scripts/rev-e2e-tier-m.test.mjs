import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runFixtureQa, parseE2eArgs as runnerParseArgs } from "./rev-e2e-harness.mjs";
import {
  containerCreateArgs,
  derivedImageTag,
  imageBuildArgs,
  parseArgs,
} from "./rev-e2e-tier-m-orchestrator.mjs";

const workflow = readFileSync(
  join(import.meta.dirname, "../../../.github/workflows/rev-e2e-proof.yml"),
  "utf8",
);
const dockerfile = readFileSync(join(import.meta.dirname, "../rev-e2e-image/Dockerfile"), "utf8");

describe("rev-e2e orchestrator parseArgs", () => {
  it("parses required arguments", () => {
    const args = parseArgs([
      "--payload-dir",
      "payload",
      "--evidence-dir",
      "evidence",
      "--output",
      "out.json",
      "--run-id",
      "gh-1",
    ]);
    expect(args.payloadDir).toBe("payload");
    expect(args.attemptId).toBe("attempt-1");
  });

  it("fails closed on missing required arguments", () => {
    assert.throws(() => parseArgs(["--payload-dir", "x"]), /missing required/);
  });

  it("rejects unsafe run ids", () => {
    assert.throws(
      () =>
        parseArgs([
          "--payload-dir",
          "p",
          "--evidence-dir",
          "e",
          "--output",
          "o",
          "--run-id",
          "bad;rm",
        ]),
      /unsafe/,
    );
  });
});

describe("rev-e2e container containment", () => {
  const args = containerCreateArgs({
    containerName: "c",
    volumeName: "v",
    runId: "r",
    image: "img",
  });

  it("keeps the REV-017 containment flags", () => {
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop");
    expect(args).toContain("no-new-privileges:true");
    expect(args).toContain("1000:1000");
  });

  it("passes the API key by name only, never by value", () => {
    const envIndex = args.indexOf("REV017_API_KEY");
    expect(envIndex).toBeGreaterThan(-1);
    expect(args[envIndex - 1]).toBe("--env");
    expect(args.join(" ")).not.toMatch(/REV017_API_KEY=/);
  });

  it("never interpolates secret values into args even when set", () => {
    process.env.REV017_API_KEY = "unit-test-secret-value";
    const withSecret = containerCreateArgs({
      containerName: "c",
      volumeName: "v",
      runId: "r",
      image: "img",
    });
    expect(withSecret.join(" ")).not.toContain("unit-test-secret-value");
    delete process.env.REV017_API_KEY;
  });

  it("runs the e2e bundle inside the container", () => {
    expect(args.join(" ")).toContain("rev-e2e-tier-m-bundle.mjs");
  });
});

describe("rev-e2e derivative image build", () => {
  it("builds from the committed Dockerfile context", () => {
    const build = imageBuildArgs({ contextDir: "/ctx", tag: "img:tag" });
    expect(build[0]).toBe("build");
    expect(build).toContain("/ctx/Dockerfile");
    expect(build).toContain("img:tag");
  });

  it("derives a per-run local tag with safe characters", () => {
    expect(derivedImageTag("gh-123-test")).toBe("praxis-rev-e2e-evidence:local-gh-123-test");
    expect(derivedImageTag("bad;chars here")).not.toMatch(/[; ]/);
  });

  it("Dockerfile derives from the exact pinned REV-003 digest", () => {
    expect(dockerfile).toContain(
      "FROM ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773",
    );
  });

  it("Dockerfile pins the bookworm git package", () => {
    expect(dockerfile).toContain("git=1:2.39.5-0+deb12u3");
    expect(dockerfile).toContain("snapshot.debian.org/archive/debian/20261201T205452Z");
  });

  it("Dockerfile drops back to the unprivileged user", () => {
    expect(
      dockerfile
        .trim()
        .split("\n")
        .some((line) => line === "USER 1000:1000"),
    ).toBe(true);
  });
});

describe("rev-e2e workflow", () => {
  it("is dispatch-only with exact authorization", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("inputs.authorization == 'RUN_REV_E2E_PROOF'");
    expect(workflow).not.toMatch(/^ {2}push:/m);
    expect(workflow).not.toMatch(/^ {2}pull_request/m);
  });

  it("bundles the runner with the production electron-shim alias", () => {
    expect(workflow).toContain("--alias:electron=./apps/desktop/src/sidecar/electron-shim.ts");
  });

  it("copies the derivative Dockerfile into the payload image context", () => {
    expect(workflow).toContain("rev-e2e-image/Dockerfile rev-e2e-payload/image-context/Dockerfile");
  });

  it("validates the bundle with --check before dispatching", () => {
    expect(workflow).toContain("node rev-e2e-payload/rev-e2e-tier-m-bundle.mjs --check");
  });

  it("fails closed when the provider secret is absent", () => {
    expect(workflow).toContain("Provision the repository secret before dispatching");
    expect(workflow).toContain("secrets.ANTHROPIC_API_KEY");
  });

  it("publishes evidence through an automation branch, never direct to main", () => {
    expect(workflow).toContain("automation/rev-e2e-evidence-");
    expect(workflow).toContain("gh pr create");
    expect(workflow).not.toContain("git push origin main");
  });

  it("includes the REV-002 kiri bootstrap probe", () => {
    expect(workflow).toContain("probe-kiri-bootstrap.mjs");
  });
});

describe("rev-e2e runner mechanics", () => {
  it("parses --check as a boolean flag", () => {
    expect(runnerParseArgs(["--check"]).check).toBe(true);
  });

  it("parses phase arguments", () => {
    const args = runnerParseArgs(["--phase", "verify", "--state-path", "/tmp/s.json"]);
    expect(args.phase).toBe("verify");
    expect(args.statePath).toBe("/tmp/s.json");
  });

  it("runFixtureQa classifies pass/fail from real execution", () => {
    const facts = runFixtureQa(
      join(
        import.meta.dirname,
        "../../../docs/super-reviewer/fixtures/rev017/fixture-introduced-defect",
      ),
    );
    expect(facts.baseline.outcome).toBe("pass");
    expect(facts.candidate.outcome).toBe("fail");
  });
});
