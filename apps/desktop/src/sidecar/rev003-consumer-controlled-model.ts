import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { IPC_CHANNELS } from "../main/ipc/channels";
import type { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";

export type ControlledModelTranscriptEntry = {
  index: number;
  receivedAt: string;
  stream: boolean;
  requestModel: string | null;
  /** Whether the review context bundle was factually embedded in the prompt. */
  bundleEmbedded: boolean;
  /** Objective/snapshot facts derived from the received prompt, when present. */
  derivedScope: {
    objectivePresent: boolean;
    sourceSnapshotId: string | null;
    baselineStatus: string | null;
  };
  responseStatus: number;
  responseContent: string | null;
  error: string | null;
};

/** Extract the validated review context bundle JSON embedded exactly once in
 * the initial reviewer prompt by review-context-dispatch. */
function extractEmbeddedBundle(bodyText: string): Record<string, unknown> | null {
  const match = /<review_context_bundle>\s*([\s\S]*?)\s*<\/review_context_bundle>/.exec(bodyText);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function bundleFacts(bundle: Record<string, unknown>): {
  objective: string | null;
  sourceSnapshotId: string | null;
  baseline: unknown;
} {
  const source =
    typeof bundle.sourceSnapshot === "object" && bundle.sourceSnapshot !== null
      ? (bundle.sourceSnapshot as Record<string, unknown>)
      : {};
  // Productive shape: the validated bundle document nests the admitted
  // objective under document.contextBundle.objective.
  const contextBundle =
    typeof bundle.contextBundle === "object" && bundle.contextBundle !== null
      ? (bundle.contextBundle as Record<string, unknown>)
      : {};
  const objective = contextBundle.objective ?? bundle.objective;
  return {
    objective: typeof objective === "string" ? objective : null,
    sourceSnapshotId: typeof source.sourceSnapshotId === "string" ? source.sourceSnapshotId : null,
    baseline: source.baseline ?? null,
  };
}

/** Build deterministic schema-valid reviewer output derived strictly from the
 * received context bundle. `findings: []` is factual to this fixture: it does
 * not inspect the snapshot, so no defect can be supported — the output never
 * invents a defect to look like a real review. */
export function deriveControlledReviewOutput(bundle: Record<string, unknown>):
  | {
      output: Record<string, unknown>;
      error?: undefined;
    }
  | {
      output?: undefined;
      error: string;
    } {
  const facts = bundleFacts(bundle);
  if (facts.objective === null || facts.objective.trim().length === 0) {
    return { error: "context bundle lacks a factual objective" };
  }
  if (
    typeof facts.sourceSnapshotId !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(facts.sourceSnapshotId)
  ) {
    return { error: "context bundle lacks a valid sourceSnapshotId" };
  }
  const baseline =
    typeof facts.baseline === "object" && facts.baseline !== null
      ? (facts.baseline as Record<string, unknown>)
      : null;
  if (baseline === null || (baseline.status !== "available" && baseline.status !== "unavailable")) {
    return { error: "context bundle lacks a factual baseline" };
  }
  return {
    output: {
      schemaVersion: 1,
      summary:
        "Controlled deterministic loopback output: schema-valid, derived from the received context bundle; not verdict-quality review evidence.",
      scope: {
        objective: facts.objective,
        sourceSnapshotId: facts.sourceSnapshotId,
        baseline,
      },
      findings: [],
      unsupportedHypotheses: [],
      limitations: [
        "controlled probe fixture: the deterministic loopback model does not inspect snapshot content; findings:[] is factual absence of inspection, never evidence of defect-freedom",
      ],
    },
  };
}

function completionContent(output: Record<string, unknown>): string {
  return `\`\`\`json\n${JSON.stringify(output)}\n\`\`\``;
}

function openAiResponse(
  content: string,
  stream: boolean,
): {
  status: number;
  headers: Record<string, string>;
  body: string;
} {
  if (!stream) {
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "rev003-controlled-completion",
        object: "chat.completion",
        created: 0,
        model: "controlled-review",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    };
  }
  const chunk = (delta: unknown, finish: string | null = null) =>
    `data: ${JSON.stringify({
      id: "rev003-controlled-completion",
      object: "chat.completion.chunk",
      created: 0,
      model: "controlled-review",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    body: `${chunk({ role: "assistant" })}${chunk({ content })}${chunk({}, "stop")}data: [DONE]\n\n`,
  };
}

/** Loopback-only deterministic output fixture. It is deliberately only the
 * model endpoint: RuntimeManager, IPC, persistence and provenance remain real.
 * The response is derived from the context bundle factually embedded in the
 * request; when the bundle is absent or invalid the fixture answers an honest
 * 400 — never a fabricated review. */
export async function startRev003ControlledModelFixture(): Promise<{
  server: Server;
  baseUrl: string;
  transcript(): ControlledModelTranscriptEntry[];
  close(): Promise<void>;
}> {
  const entries: ControlledModelTranscriptEntry[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end("not found");
      return;
    }
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const entry: ControlledModelTranscriptEntry = {
        index: entries.length,
        receivedAt: new Date().toISOString(),
        stream: false,
        requestModel: null,
        bundleEmbedded: false,
        derivedScope: { objectivePresent: false, sourceSnapshotId: null, baselineStatus: null },
        responseStatus: 500,
        responseContent: null,
        error: null,
      };
      entries.push(entry);
      try {
        const parsed = JSON.parse(body || "{}") as {
          stream?: boolean;
          model?: string;
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        entry.stream = parsed.stream === true;
        entry.requestModel = typeof parsed.model === "string" ? parsed.model : null;
        const promptText = (parsed.messages ?? [])
          .map((message) =>
            typeof message?.content === "string"
              ? message.content
              : Array.isArray(message?.content)
                ? (message.content as Array<{ text?: string }>)
                    .map((part) => (typeof part?.text === "string" ? part.text : ""))
                    .join("\n")
                : "",
          )
          .join("\n");
        const bundle = extractEmbeddedBundle(promptText);
        entry.bundleEmbedded = bundle !== null;
        if (bundle === null) {
          entry.error = "no review context bundle embedded in the request";
          entry.responseStatus = 400;
          response.writeHead(400, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              error: {
                message:
                  "controlled fixture requires the review context bundle in the prompt; refusing to fabricate review output",
                type: "controlled_fixture_no_bundle",
              },
            }),
          );
          return;
        }
        const facts = bundleFacts(bundle);
        entry.derivedScope = {
          objectivePresent: facts.objective !== null,
          sourceSnapshotId: facts.sourceSnapshotId,
          baselineStatus:
            typeof (facts.baseline as Record<string, unknown> | null)?.status === "string"
              ? ((facts.baseline as Record<string, unknown>).status as string)
              : null,
        };
        const derived = deriveControlledReviewOutput(bundle);
        if (derived.error !== undefined) {
          entry.error = derived.error;
          entry.responseStatus = 400;
          response.writeHead(400, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              error: { message: derived.error, type: "controlled_fixture_underivable" },
            }),
          );
          return;
        }
        const content = completionContent(derived.output as Record<string, unknown>);
        entry.responseContent = content;
        entry.responseStatus = 200;
        const completion = openAiResponse(content, entry.stream);
        response.writeHead(completion.status, completion.headers);
        response.end(completion.body);
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error);
        entry.responseStatus = 400;
        response.writeHead(400).end("malformed json");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    transcript: () => entries.map((entry) => ({ ...entry })),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Configures the controlled model through normal product IPC surfaces. The
 * caller supplies the real transport implementation; this function never writes
 * model rows directly and never touches the database/store. */
export async function configureRev003ControlledModelThroughProductIpc(input: {
  invoke: typeof invokeProductIpcOverWebsocket;
  port: number;
  token: string;
  fixtureBaseUrl: string;
}): Promise<{ provider: string; modelId: string; transport: string }> {
  const provider = "rev003-controlled-probe";
  const controlledModel = "controlled-review";
  await input.invoke({
    port: input.port,
    token: input.token,
    channel: IPC_CHANNELS.modelUpsertCustomProvider,
    args: [
      {
        provider,
        name: "REV-003 controlled probe provider",
        baseUrl: input.fixtureBaseUrl,
        apiKey: "probe-controlled-no-external-credential",
        api: "openai-completions",
        authHeader: true,
        models: [
          {
            id: controlledModel,
            name: "REV-003 controlled deterministic review model",
            contextWindow: 128000,
            maxTokens: 4096,
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0 },
          },
        ],
      },
    ],
  });
  const modelId = `${provider}/${controlledModel}`;
  await input.invoke({
    port: input.port,
    token: input.token,
    channel: IPC_CHANNELS.modelSetDefault,
    args: [modelId],
  });
  return {
    provider,
    modelId,
    transport: "renderer_or_host_to_sidecar_websocket_rpc_dispatch",
  };
}
