import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { IPC_CHANNELS } from "../main/ipc/channels";
import type { invokeProductIpcOverWebsocket } from "./rev003-consumer-probe-transport";

const deterministicReviewJson = JSON.stringify({
  summary: "controlled deterministic review output",
  issues: [
    {
      severity: "low",
      title: "controlled fixture observation",
      detail: "deterministic output supplied by the probe-controlled loopback model fixture",
    },
  ],
});

function openAiResponse(stream: boolean): {
  status: number;
  headers: Record<string, string>;
  body: string;
} {
  const content = `\`\`\`json\n${deterministicReviewJson}\n\`\`\``;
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
 * model endpoint: RuntimeManager, IPC, persistence and provenance remain real. */
export async function startRev003ControlledModelFixture(): Promise<{
  server: Server;
  baseUrl: string;
  close(): Promise<void>;
}> {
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
      let stream = false;
      try {
        stream = JSON.parse(body || "{}").stream === true;
      } catch {
        response.writeHead(400).end("malformed json");
        return;
      }
      const completion = openAiResponse(stream);
      response.writeHead(completion.status, completion.headers);
      response.end(completion.body);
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
