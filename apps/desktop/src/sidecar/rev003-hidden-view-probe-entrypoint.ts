import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";

import { ReviewExecutionStore } from "../main/agent/review-execution-store";
import { ReviewLedgerStore } from "../main/agent/review-ledger-store";
import {
  composeRev003HiddenViewExecution,
  hiddenViewComposerProofOutcome,
} from "../main/browser/rev003-hidden-view-execution-composer";
import { productionHiddenViewFactStores } from "../main/browser/review-hidden-view-execution-facts";
import { readHiddenViewProbeProvenanceManifest } from "../main/browser/review-hidden-view-probe-provenance";

const activationEnv = "MODUS_REV003_HIDDEN_VIEW_PROBE";
const resultPathEnv = "MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT";
const artifactRootEnv = "MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT";
const provenanceEnv = "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE";

export type Rev003HiddenViewProbeTerminalOutcome =
  | "proof_pass"
  | "proof_failed"
  | "infrastructure_inconclusive";

type ProbeEnv = Record<string, string | undefined>;

function nonEmpty(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function nowIso(): string {
  return new Date().toISOString();
}

function writeAtomicJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function fixtureRoot(env: ProbeEnv): string {
  if (nonEmpty(env.MODUS_RESOURCES_PATH)) {
    return join(env.MODUS_RESOURCES_PATH, "rev003-hidden-view-fixture");
  }
  return join(process.cwd(), "apps/desktop/rev003-hidden-view-fixture");
}

async function serveProbeFixture(
  env: ProbeEnv,
): Promise<{ server: Server; fixtureUrl: string; root: string }> {
  const root = fixtureRoot(env);
  if (!existsSync(join(root, "index.html")) || !existsSync(join(root, "marker-renderer.js"))) {
    throw new Error("packaged hidden-view fixture is missing");
  }
  const server = createServer((request, response) => {
    const path =
      request.url === "/" || request.url === "/index.html"
        ? "index.html"
        : request.url === "/marker-renderer.js"
          ? "marker-renderer.js"
          : undefined;
    if (!path) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": path.endsWith(".html")
        ? "text/html; charset=utf-8"
        : "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(readFileSync(join(root, path)));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind");
  return { server, fixtureUrl: `http://127.0.0.1:${address.port}/index.html`, root };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose) => {
    server.close(() => resolveClose());
    // Browser clients can keep fixture connections alive after the final
    // response; probe teardown must not depend on those sockets closing first.
    server.closeAllConnections();
    server.closeIdleConnections();
  });
}

export function rev003HiddenViewProbeActivated(env: ProbeEnv): boolean {
  return env[activationEnv] === "1";
}

/** Probe-only packaged entrypoint boundary. It is completely inert unless the
 * Tauri parent explicitly forwards MODUS_REV003_HIDDEN_VIEW_PROBE=1. The
 * boundary never fabricates ReviewRun provenance: without an externally
 * established factual admission manifest it terminates as
 * infrastructure_inconclusive. Execution composition is intentionally not
 * started from partial inputs. */
export type Rev003HiddenViewProbeEntrypointOptions = {
  virtualWindow?: unknown;
  provision?: () => Promise<void>;
};

export async function runRev003HiddenViewProbeEntrypoint(
  env: ProbeEnv = process.env,
  options: Rev003HiddenViewProbeEntrypointOptions = {},
): Promise<void> {
  if (!rev003HiddenViewProbeActivated(env)) return;
  const resultPath = env[resultPathEnv];
  if (!nonEmpty(resultPath)) {
    console.error("[rev003-hidden-view-probe] result path is required");
    return;
  }
  const artifactRoot = nonEmpty(env[artifactRootEnv]) ? resolve(env[artifactRootEnv]) : undefined;
  const startedAt = nowIso();
  let fixtureServer: Server | undefined;
  let terminalWritten = false;
  const observationRunId = env.GITHUB_RUN_ID ? `ci-${env.GITHUB_RUN_ID}` : "ci-local";
  const observationAttemptId = env.GITHUB_RUN_ATTEMPT ? `ci-${env.GITHUB_RUN_ATTEMPT}` : "ci-local";
  const externalCorrelation = {
    observationRunId,
    observationAttemptId,
    nonProductiveCorrelationOnly: true as const,
    provenanceSourceOfTruth: "per_scenario_productive_execution_facts" as const,
  };

  const writeTerminal = (
    outcome: Rev003HiddenViewProbeTerminalOutcome,
    reason: string | undefined,
    supporting: Record<string, string | string[]>,
    identity: {
      evidenceDocumentPath?: string;
      scenarioFacts?: Array<{
        hiddenState: string;
        runId: string;
        attemptId: string;
        captureSessionId: string;
      }>;
    } = {},
  ) => {
    writeAtomicJson(resolve(resultPath), {
      schemaVersion: 1,
      kind: "rev003-hidden-view-ci-probe-result",
      proofOutcome: outcome,
      externalCorrelation,
      rawArtifactRoot: artifactRoot,
      artifactsMeasuredAtExecution: true,
      platform: { os: process.platform, arch: process.arch },
      startedAt,
      finishedAt: nowIso(),
      productiveProbeEntrypointBoundary: true,
      externallyAdmittedProvenanceRequired: true,
      syntheticOriginOrModelSelection: false,
      ...(reason !== undefined ? { inconclusiveOrFailureReason: reason } : {}),
      ...(identity.evidenceDocumentPath !== undefined
        ? { evidenceDocumentPath: identity.evidenceDocumentPath }
        : {}),
      ...(identity.scenarioFacts !== undefined ? { scenarioFacts: identity.scenarioFacts } : {}),
      infrastructureInconclusiveNeverCountsAsProof: true,
      infrastructureInconclusiveBreaksConsecutivePassCounting: true,
      supportingArtifacts: supporting,
      claims: {
        productWideReady: false,
        multiplatformSupport: false,
        rev003Homologated: false,
        hiddenViewHomologated: false,
        temporalStability: false,
      },
    });
    terminalWritten = true;
  };

  try {
    try {
      await options.provision?.();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeTerminal("infrastructure_inconclusive", `probe provisioning failed: ${message}`, {});
      return;
    }
    let fixtureUrl: string | undefined;
    try {
      const fixture = await serveProbeFixture(env);
      fixtureServer = fixture.server;
      fixtureUrl = fixture.fixtureUrl;
    } catch (error) {
      console.error("[rev003-hidden-view-probe] fixture server unavailable", error);
    }

    const missing: string[] = [];
    if (!artifactRoot) missing.push(artifactRootEnv);
    if (!nonEmpty(env[provenanceEnv])) missing.push(provenanceEnv);
    if (!fixtureUrl) missing.push("packaged fixture loopback URL");
    if (!options.virtualWindow) missing.push("real virtual window");
    if (missing.length > 0) {
      writeTerminal(
        "infrastructure_inconclusive",
        `probe-only entrypoint cannot establish required factual execution inputs; missing ${missing.join(", ")}`,
        {},
      );
      return;
    }

    try {
      const manifest = readHiddenViewProbeProvenanceManifest(
        JSON.parse(readFileSync(resolve(env[provenanceEnv] as string), "utf8")),
      );
      const ledger = new ReviewLedgerStore();
      const execution = new ReviewExecutionStore();
      const composed = await composeRev003HiddenViewExecution({
        artifactRoot: artifactRoot as string,
        fixtureUrl: fixtureUrl as string,
        manifest,
        virtualWindow: options.virtualWindow as never,
        stores: productionHiddenViewFactStores(ledger, execution),
        externalCorrelation,
      });
      writeTerminal("proof_pass", undefined, composed.supportingArtifacts, {
        evidenceDocumentPath: composed.evidenceDocumentPath,
        scenarioFacts: composed.scenarioFacts,
      });
    } catch (error) {
      const outcome = hiddenViewComposerProofOutcome(error);
      const message = error instanceof Error ? error.message : String(error);
      writeTerminal(outcome, `${outcome}: ${message}`, {});
    }
  } catch (error) {
    if (!terminalWritten) {
      const message = error instanceof Error ? error.message : String(error);
      writeTerminal(
        "infrastructure_inconclusive",
        `unclassified probe entrypoint failure: ${message}`,
        {},
      );
    }
  } finally {
    if (fixtureServer) await closeServer(fixtureServer);
  }
}
