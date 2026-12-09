import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workflowDirectory = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
const authorizedWorkflows = new Map([
  ["plugin-sandbox-probe-linux.yml", "RUN_LINUX_PROBE"],
  ["plugin-sandbox-probe-windows.yml", "RUN_WINDOWS_PROBE"],
  ["plugin-sandbox-probe-macos.yml", "RUN_MACOS_PROBE"],
  ["plugin-security-scenarios.yml", "RUN_PLUGIN_SECURITY_SCENARIOS"],
  ["kiri-reviewer-proof.yml", "RUN_KIRI_REV002_PROOF"],
  ["kiri-rev003-stability.yml", "RUN_KIRI_REV002_PROOF"],
  ["kiri-rev003-productive-stability.yml", "RUN_KIRI_PRODUCTIVE_PROOF"],
  ["rev017-evaluation-proof.yml", "RUN_REV017_EVALUATION_PROOF"],
  ["rev-e2e-proof.yml", "RUN_REV_E2E_PROOF"],
]);

function topLevelSection(source, sectionName) {
  const lines = source.split(/\r?\n/);
  const start = lines.indexOf(`${sectionName}:`);
  assert.notEqual(start, -1, `missing top-level ${sectionName}: section`);

  const end = lines.findIndex(
    (line, index) => index > start && /^[A-Za-z][A-Za-z0-9_-]*:\s*$/.test(line),
  );
  return lines.slice(start + 1, end === -1 ? lines.length : end);
}

function topLevelKeys(sectionLines) {
  return sectionLines.flatMap((line) => {
    const match = line.match(/^ {2}([A-Za-z][A-Za-z0-9_-]*):\s*$/);
    return match ? [match[1]] : [];
  });
}

function assertManualAuthorization(source, token, fileName) {
  const triggerLines = topLevelSection(source, "on");
  const allowsReviewedMainPush = fileName.startsWith("kiri-");
  assert.deepEqual(
    topLevelKeys(triggerLines),
    allowsReviewedMainPush ? ["workflow_dispatch", "push"] : ["workflow_dispatch"],
    `${fileName} must only trigger manually or through a reviewed main push`,
  );
  if (allowsReviewedMainPush) {
    const triggerText = triggerLines.join("\n");
    assert.match(triggerText, /branches: \[main\]/, `${fileName} push trigger must be main-only`);
    assert.match(
      triggerText,
      /kiri-compatibility-matrix\.json/,
      `${fileName} push trigger must be path-scoped`,
    );
  }
  assert.match(
    triggerLines.join("\n"),
    /^ {2}workflow_dispatch:\n {4}inputs:\n {6}authorization:\n {8}description: .+\n {8}required: true\n {8}type: string$/m,
    `${fileName} must require an explicit authorization input`,
  );

  const jobLines = topLevelSection(source, "jobs");
  const jobHeaders = jobLines.flatMap((line, index) => {
    const match = line.match(/^ {2}([a-z][a-z0-9_-]*):\s*$/);
    return match ? [{ index, name: match[1] }] : [];
  });
  assert.ok(jobHeaders.length > 0, `${fileName} must define a job`);

  for (const [index, job] of jobHeaders.entries()) {
    const end = jobHeaders[index + 1]?.index ?? jobLines.length;
    const jobText = jobLines.slice(job.index, end).join("\n");
    assert.ok(
      jobText.includes(
        allowsReviewedMainPush
          ? `if: github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.authorization == '${token}')`
          : `if: github.event_name == 'workflow_dispatch' && inputs.authorization == '${token}'`,
      ),
      `${fileName} job ${job.name} must require manual dispatch and ${token}`,
    );
  }
}

test("sensitive probe and scenario workflows require manual dispatch and explicit authorization", () => {
  for (const [fileName, token] of authorizedWorkflows) {
    const source = readFileSync(`${workflowDirectory}/${fileName}`, "utf8");
    assertManualAuthorization(source, token, fileName);
  }
});

test("REV-003 stability workflow chains three independent Linux executions", () => {
  const source = readFileSync(`${workflowDirectory}/kiri-rev003-stability.yml`, "utf8");
  for (const runNumber of [1, 2, 3]) {
    assert.match(source, new RegExp(`linux-x64-deb-run-${runNumber}:`));
    assert.ok(source.includes(`kiri-rev003-stability-linux-x64-run-${runNumber}`));
    assert.ok(source.includes(`rev003-evidence-stability-run-${runNumber}`));
  }
  assert.ok(source.includes("needs: linux-x64-deb-run-1"));
  assert.ok(source.includes("needs: linux-x64-deb-run-2"));
  assert.ok(source.includes("linux-x64-runtime-manager-proof:"));
  assert.ok(source.includes("needs: linux-x64-deb-run-3"));
  assert.ok(source.includes("--bin kiri-runtime-proof"));
  assert.ok(source.includes("validate-rev003-evidence.mjs"));
});

test("productive RuntimeManager stability workflow chains three isolated Linux executions", () => {
  const source = readFileSync(`${workflowDirectory}/kiri-rev003-productive-stability.yml`, "utf8");
  assert.ok(!source.includes("kiri-rev003-stability.yml"));
  assert.ok(!source.includes("probe-kiri-bootstrap.mjs"));
  assert.ok(!source.includes("probe-rev003-kiri-evidence.mjs"));
  for (const runNumber of [1, 2, 3]) {
    assert.match(source, new RegExp(`linux-x64-runtime-manager-run-${runNumber}:`));
    assert.ok(source.includes(`runtime-manager-state-run-${runNumber}`));
    assert.ok(source.includes(`runtime-manager-proof-run-${runNumber}`));
    assert.ok(
      source.includes(`kiri-runtime-manager-productive-stability-linux-x64-run-${runNumber}`),
    );
  }
  assert.ok(source.includes("needs: linux-x64-runtime-manager-run-1"));
  assert.ok(source.includes("needs: linux-x64-runtime-manager-run-2"));
  assert.equal((source.match(/manifest_count=/g) ?? []).length, 3);
  assert.equal((source.match(/test "\$manifest_count" -eq 1/g) ?? []).length, 3);
  assert.equal((source.match(/--bin kiri-runtime-proof/g) ?? []).length, 3);
  assert.equal(
    (source.match(/node apps\/desktop\/scripts\/validate-rev003-evidence\.mjs/g) ?? []).length,
    3,
  );
});

test("probe and worker commands stay inside the manually authorized workflows", () => {
  const workflowFiles = readdirSync(workflowDirectory).filter((fileName) =>
    /\.ya?ml$/.test(fileName),
  );
  const safeCiCompileCommands = [
    "run: cargo fmt --manifest-path crates/plugin-sandbox-probe/Cargo.toml -- --check",
    "run: cargo check --locked -p plugin-sandbox-probe --all-targets",
  ];
  const manualScenarioNames =
    "adversarial bypass hardening|enforces timeout for hanging or infinite-looping community plugins|throws WasmFuelExhaustedError and cleanly interrupts infinite/runaway loop|captures fuel exhaustion gracefully in executeWasm without crashing host";

  for (const fileName of workflowFiles) {
    if (authorizedWorkflows.has(fileName)) continue;

    const source = readFileSync(`${workflowDirectory}/${fileName}`, "utf8");
    const referenceLines = source
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /plugin-sandbox-probe|--probe\b|--worker\b/i.test(line));

    if (fileName === "ci.yml") {
      assert.deepEqual(
        referenceLines,
        safeCiCompileCommands,
        "automatic CI may only format and compile the sandbox probe crate",
      );
      continue;
    }

    assert.deepEqual(
      referenceLines,
      [],
      `${fileName} must not reference probes or workers without a manual authorization gate`,
    );
  }

  const ciSource = readFileSync(`${workflowDirectory}/ci.yml`, "utf8");
  const safeScenarioPattern = `^(?!.*(?:${manualScenarioNames}))`;
  const automaticVitestCommands = ciSource
    .split(/\r?\n/)
    .filter((line) => /npm run test(?:\s|$)|npx vitest run/.test(line));
  const automaticScenarioCommands = automaticVitestCommands.filter(
    (line) =>
      /npm run test(?:\s|$)/.test(line) ||
      (/npx vitest run/.test(line) &&
        /apps\/desktop\/src\/main\/agent\/harness\/plugin(?:\s|\/)/.test(line)),
  );

  assert.equal(
    automaticScenarioCommands.length,
    2,
    "automatic CI must have exactly the root and plugin Vitest suites under review",
  );
  assert.ok(
    automaticScenarioCommands.every((line) =>
      line.includes(`--testNamePattern='${safeScenarioPattern}'`),
    ),
    "root and plugin Vitest suites must exclude manually authorized security scenarios",
  );

  const manualScenarioSource = readFileSync(
    `${workflowDirectory}/plugin-security-scenarios.yml`,
    "utf8",
  );
  assert.ok(
    manualScenarioSource.includes(`--testNamePattern='(${manualScenarioNames})'`),
    "the manual scenario workflow must select the excluded security cases",
  );
});
