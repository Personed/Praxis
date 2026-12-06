import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";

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

function supportingArtifact(root: string, name: string, value: unknown): string {
  const path = join(root, "supporting", name);
  writeAtomicJson(path, value);
  return path;
}

function copyIfExists(source: string | undefined, root: string, name: string): string | undefined {
  if (!nonEmpty(source) || !existsSync(source)) return undefined;
  mkdirSync(join(root, "supporting"), { recursive: true });
  const target = join(root, "supporting", name);
  copyFileSync(source, target);
  return target;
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
  return new Promise((resolveClose) => server.close(() => resolveClose()));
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

  const writeTerminal = (reason: string, supporting: Record<string, string>) => {
    writeAtomicJson(resolve(resultPath), {
      schemaVersion: 1,
      kind: "rev003-hidden-view-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive" satisfies Rev003HiddenViewProbeTerminalOutcome,
      runId: env.GITHUB_RUN_ID ? `ci-${env.GITHUB_RUN_ID}` : `local-probe-${process.pid}`,
      attemptId: env.GITHUB_RUN_ATTEMPT ? `ci-${env.GITHUB_RUN_ATTEMPT}` : "local-attempt-1",
      rawArtifactRoot: artifactRoot,
      artifactsMeasuredAtExecution: true,
      platform: { os: process.platform, arch: process.arch },
      startedAt,
      finishedAt: nowIso(),
      productiveProbeEntrypointBoundary: true,
      externallyAdmittedProvenanceRequired: true,
      syntheticOriginOrModelSelection: false,
      inconclusiveOrFailureReason: reason,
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

    const reason =
      missing.length > 0
        ? `probe-only entrypoint cannot establish factual externally admitted ReviewRun provenance; missing ${missing.join(", ")}`
        : "factual provenance manifest is present, but the productive execution composer is not available in this packaged build slice";

    const supporting: Record<string, string> = {};
    if (artifactRoot) {
      supporting.runtimeDiagnosticsExport = supportingArtifact(
        artifactRoot,
        "runtime-diagnostics.json",
        {
          schemaVersion: 1,
          kind: "rev003-hidden-view-runtime-diagnostics",
          generatedAt: nowIso(),
          platform: process.platform,
          arch: process.arch,
          pid: process.pid,
          probeOnlyActivation: true,
          packagedEntrypointBoundary: true,
          realVirtualWindowAvailable: options.virtualWindow !== undefined,
          fixtureUrl,
        },
      );
      supporting.driverWindowDisplayDiagnostics = supportingArtifact(
        artifactRoot,
        "driver-window-display-diagnostics.json",
        {
          schemaVersion: 1,
          kind: "rev003-hidden-view-driver-window-display-diagnostics",
          generatedAt: nowIso(),
          displayServer: env.XDG_SESSION_TYPE ?? env.WAYLAND_DISPLAY ?? env.DISPLAY ?? "unknown",
          nativeWindowControlsReverse: nonEmpty(env.MODUS_WINDOW_CONTROLS_REVERSE_PORT),
        },
      );
      const provenance = copyIfExists(env[provenanceEnv], artifactRoot, "review-provenance.json");
      if (provenance) supporting.reviewProvenanceExport = provenance;
      supporting.negativeControlArtifacts = supportingArtifact(
        artifactRoot,
        "negative-controls.json",
        {
          schemaVersion: 1,
          kind: "rev003-hidden-view-negative-control-artifacts",
          generatedAt: nowIso(),
          measured: false,
          status: "not_measured",
          reason:
            "mandatory negative-control matrix execution is not implemented in this entrypoint slice",
        },
      );
    }
    writeTerminal(reason, supporting);
  } catch (error) {
    if (!terminalWritten) {
      const message = error instanceof Error ? error.message : String(error);
      writeTerminal(`unclassified probe entrypoint failure: ${message}`, {});
    }
  } finally {
    if (fixtureServer) await closeServer(fixtureServer);
  }
}
