// Shared local-model wiring for the REV Tier M lanes — starts a pinned
// llama.cpp llama-server on loopback inside the container and registers a
// dynamic OpenAI-compatible provider on a Pi ModelRegistry. No API keys are
// involved: the server is local, the container runs with --network none, and
// the static provider key is a non-secret placeholder.

import { spawn } from "node:child_process";

export const LOCAL_PROVIDER = "local";
export const LOCAL_SERVER_PORT = 8080;
export const LOCAL_SERVER_HOST = "127.0.0.1";
export const DEFAULT_LLAMA_SERVER_BIN = "/opt/llama/bin/llama-server";
export const DEFAULT_MODEL_PATH = "/work/model.gguf";
export const LOCAL_MODEL_CONTEXT_WINDOW = 16384;
export const LOCAL_MODEL_BOOT_TIMEOUT_MS = 240_000;

export function localModelConfig(env = process.env) {
  const modelPath = env.REV_MODEL_PATH ?? DEFAULT_MODEL_PATH;
  const modelId = env.REV_MODEL_ID;
  if (!modelId) {
    throw new Error("REV_MODEL_ID is required — the logical id of the local quantized model");
  }
  const serverBin = env.REV_LLAMA_SERVER_BIN ?? DEFAULT_LLAMA_SERVER_BIN;
  return { modelPath, modelId, serverBin };
}

/** Registers the dynamic OpenAI-compatible provider. Exported for tests. */
export function registerLocalProvider(modelRegistry, { modelId, port = LOCAL_SERVER_PORT }) {
  modelRegistry.registerProvider(LOCAL_PROVIDER, {
    name: "Local llama.cpp",
    baseUrl: `http://${LOCAL_SERVER_HOST}:${port}/v1`,
    apiKey: "local-no-key",
    api: "openai-completions",
    models: [
      {
        id: modelId,
        name: modelId,
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: LOCAL_MODEL_CONTEXT_WINDOW,
        maxTokens: 4096,
      },
    ],
  });
  const model = modelRegistry.find(LOCAL_PROVIDER, modelId);
  if (!model) {
    throw new Error(`local model registration failed: ${LOCAL_PROVIDER}/${modelId} not found`);
  }
  return model;
}

/** Builds the llama-server argv. Exported for tests. */
export function llamaServerArgs({ modelPath, port = LOCAL_SERVER_PORT }) {
  return [
    "--model",
    modelPath,
    "--host",
    LOCAL_SERVER_HOST,
    "--port",
    String(port),
    "--ctx-size",
    String(LOCAL_MODEL_CONTEXT_WINDOW),
    "--temp",
    "0",
    "--parallel",
    "1",
  ];
}

async function waitForHealth(port, child, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`llama-server exited during boot with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(`http://${LOCAL_SERVER_HOST}:${port}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
      lastError = new Error(`health status ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `llama-server health check timed out: ${lastError instanceof Error ? lastError.message : lastError}`,
  );
}

/** Best-effort llama-server cleanup. Exported for tests; never throws. */
export function stopChildProcess(child) {
  const cleanup = { attempted: false, ok: true };
  if (child.exitCode !== null) {
    cleanup.reason = "already-exited";
    return cleanup;
  }
  cleanup.attempted = true;
  try {
    cleanup.ok = child.kill("SIGTERM") === true;
    if (!cleanup.ok) cleanup.reason = "kill-returned-false";
  } catch (error) {
    cleanup.ok = false;
    cleanup.error = error instanceof Error ? error.message : String(error);
  }
  cleanup.detached = true;
  try {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref?.();
  } catch (error) {
    cleanup.detached = false;
    cleanup.detachError = error instanceof Error ? error.message : String(error);
  }
  return cleanup;
}

/** Starts llama-server as a child process and waits for health. */
export async function startLocalModelServer({
  modelPath,
  serverBin = DEFAULT_LLAMA_SERVER_BIN,
  port = LOCAL_SERVER_PORT,
}) {
  const child = spawn(serverBin, llamaServerArgs({ modelPath, port }), {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (chunk) => {
    stdout = `${stdout}${chunk}`.slice(-4000);
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-4000);
  });
  try {
    await waitForHealth(port, child, LOCAL_MODEL_BOOT_TIMEOUT_MS);
  } catch (error) {
    stopChildProcess(child);
    throw new Error(
      `${error instanceof Error ? error.message : error}\nserver stderr: ${stderr.slice(-1000)}`,
    );
  }
  return {
    port,
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    stop: () => stopChildProcess(child),
  };
}
