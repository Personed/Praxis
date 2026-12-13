import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ipcMain } from "./electron-shim";
import {
  configureRev003ControlledModelThroughProductIpc,
  startRev003ControlledModelFixture,
} from "./rev003-consumer-controlled-model";
import {
  rev003ConsumerProbeActivated,
  runRev003ConsumerProbeEntrypoint,
} from "./rev003-consumer-probe-entrypoint";
import { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";
import { type RpcServer, startRpcServer } from "./rpc";

let server: RpcServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  ipcMain.removeHandler("probe:transport-check");
});

describe("REV-003 consumer probe infrastructure", () => {
  it("is inert unless explicitly activated and writes a fail-closed boundary result", async () => {
    expect(rev003ConsumerProbeActivated({})).toBe(false);
    await runRev003ConsumerProbeEntrypoint({});
    const dir = mkdtempSync(join(tmpdir(), "consumer-probe-boundary-"));
    const resultPath = join(dir, "result.json");
    await runRev003ConsumerProbeEntrypoint({
      MODUS_REV003_CONSUMER_PROBE: "1",
      MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath,
      MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT: join(dir, "raw"),
    });
    const parsed = JSON.parse(readFileSync(resultPath, "utf8"));
    expect(parsed).toMatchObject({
      kind: "rev003-consumer-convergence-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      consumerProbeExecutionImplemented: true,
      claims: { consumerProbeExecuted: false, consumerConvergenceHomologated: false },
    });
    // Fail-closed without transport wiring: the composition cannot run, and
    // the result honestly reports the missing input — never proof.
    expect(parsed.inconclusiveOrFailureReason).toContain("transport");
  });

  it("invokes product IPC through the real WebSocket RPC transport", async () => {
    ipcMain.handle("probe:transport-check", async (_event, value: string) => ({ echo: value }));
    server = await startRpcServer(0, "secret-token");
    const result = await invokeProductIpcOverWebsocket<{ echo: string }>({
      port: server.port,
      token: "secret-token",
      channel: "probe:transport-check",
      args: ["factual-transport"],
    });
    expect(result).toEqual({
      value: { echo: "factual-transport" },
      transport: "renderer_or_host_to_sidecar_websocket_rpc_dispatch",
    });
  });

  it("serves deterministic schema-valid output derived from the embedded bundle", async () => {
    const fixture = await startRev003ControlledModelFixture();
    try {
      expect(fixture.baseUrl.startsWith("http://127.0.0.1:")).toBe(true);
      // Without a bundle the fixture refuses to fabricate — honest 400.
      const noBundle = await fetch(`${fixture.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "controlled-review", messages: [] }),
      });
      expect(noBundle.status).toBe(400);

      const snapshotId = `sha256:${"a".repeat(64)}`;
      // Exactly the productive validated-document shape: objective nested
      // under contextBundle, snapshot facts under sourceSnapshot.
      const bundle = {
        contextBundle: { objective: "review the controlled diff" },
        sourceSnapshot: {
          sourceSnapshotId: snapshotId,
          baseline: { status: "available", reference: "abc123" },
        },
      };
      const response = await fetch(`${fixture.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "controlled-review",
          messages: [
            {
              role: "user",
              content: `<review_context_bundle>\n${JSON.stringify(bundle)}\n</review_context_bundle>`,
            },
          ],
        }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      const content = body.choices[0].message.content as string;
      // The output must parse through the REAL reviewer output contract.
      const { parseReviewerChildOutput } = await import("../main/agent/reviewer-child-output");
      const parsed = parseReviewerChildOutput(content);
      expect(parsed.findings).toEqual([]);
      expect(parsed.scope.objective).toBe("review the controlled diff");
      expect(parsed.scope.sourceSnapshotId).toBe(snapshotId);
      expect(parsed.scope.baseline).toEqual({ status: "available", reference: "abc123" });
      // Transcript records the factual derivation.
      const transcript = fixture.transcript();
      expect(transcript).toHaveLength(2);
      expect(transcript[1]?.bundleEmbedded).toBe(true);
      expect(transcript[1]?.derivedScope.sourceSnapshotId).toBe(snapshotId);
      expect(transcript[1]?.responseContent).toBe(content);
      expect(transcript[0]?.bundleEmbedded).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  it("configures the controlled model only through product IPC surfaces", async () => {
    const calls: Array<{ channel: string; args: unknown[] }> = [];
    const invoke = vi.fn(async (input: { channel: string; args?: unknown[] }) => {
      calls.push({ channel: input.channel, args: input.args ?? [] });
      return { value: undefined, transport: "test" as never };
    });
    const result = await configureRev003ControlledModelThroughProductIpc({
      invoke: invoke as never,
      port: 1234,
      token: "token",
      fixtureBaseUrl: "http://127.0.0.1:9999/v1",
    });
    expect(result.modelId).toBe("rev003-controlled-probe/controlled-review");
    expect(calls.map((call) => call.channel)).toEqual([
      "model:upsert-custom-provider",
      "model:set-default",
    ]);
    expect(calls[0]?.args[0]).toMatchObject({
      provider: "rev003-controlled-probe",
      baseUrl: "http://127.0.0.1:9999/v1",
      api: "openai-completions",
    });
  });
});
