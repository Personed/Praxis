import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureProvider,
  deleteCustomProvider,
  disconnectProvider,
  findModel,
  getModelRegistry,
  getProviderDetail,
  listModels,
  listProviderConnectionMethods,
  resolveModelThinking,
  upsertCustomProvider,
} from "../model-service";

const userData = mkdtempSync(join(tmpdir(), "praxis-subq-"));
const modelId = "subq/subq-savant-1.4";
vi.mock("electron", () => ({ app: { getPath: () => userData } }));

beforeEach(() => {
  vi.stubEnv("SUBQ_API_KEY", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe("SubQ", () => {
  it("offers Savant with API key auth and respects a configured relay", async () => {
    expect(listProviderConnectionMethods("subq")).toEqual([{ kind: "api-key", label: "API key" }]);
    expect(getProviderDetail("subq")).toMatchObject({
      name: "SubQ",
      source: "builtin",
      configured: false,
      models: [
        {
          id: "subq-savant-1.4",
          contextWindow: 4_000_000,
          maxTokens: 128_000,
          thinkingLevels: ["low", "high", "max"],
          enabled: false,
        },
      ],
    });
    vi.stubEnv("SUBQ_API_KEY", "env-key");
    expect(getProviderDetail("subq")).toMatchObject({
      configured: true,
      authSource: "environment",
      authLabel: "SUBQ_API_KEY",
    });
    const registry = getModelRegistry();
    expect(await registry.getApiKeyForProvider("subq")).toBe("env-key");

    const detail = await configureProvider({
      provider: "subq",
      apiKey: " stored-key ",
      baseUrl: "https://relay.example.test/v1",
    });
    expect(detail).toMatchObject({ authSource: "stored", enabledModelCount: 1 });
    expect(JSON.stringify(detail)).not.toContain("stored-key");
    expect(await registry.getApiKeyForProvider("subq")).toBe("stored-key");
    expect(listModels()).toContainEqual(
      expect.objectContaining({ id: modelId, providerName: "SubQ" }),
    );
    expect(findModel(modelId)?.baseUrl).toBe("https://relay.example.test/v1");

    await disconnectProvider("subq");
    expect(findModel(modelId)?.baseUrl).toBe("https://api.subq.ai/v1");
    expect(await registry.getApiKeyForProvider("subq")).toBe("env-key");
    expect(listModels().some((model) => model.id === modelId)).toBe(false);
  });

  it("streams tool calls with Savant's Chat Completions parameters through Pi", async () => {
    vi.stubEnv("SUBQ_API_KEY", "env-key");
    expect(getProviderDetail("subq")?.configured).toBe(true);
    const model = findModel(modelId);
    if (!model) throw new Error("Savant was not registered");
    const auth = await getModelRegistry().getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) throw new Error("Missing SubQ key");
    expect(model.input).toEqual(["text", "image"]);
    const call = {
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "list", arguments: "{}" },
    };
    const chunk = {
      choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: "tool_calls" }],
    };
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const selected = resolveModelThinking(model, "max");
    if (selected.thinkingLevel === "off") throw new Error("Savant requires reasoning");
    const message = await completeSimple(
      selected.model,
      {
        systemPrompt: "Review the project.",
        messages: [{ role: "user", content: "List files", timestamp: 0 }],
        tools: [{ name: "list", description: "List files", parameters: Type.Object({}) }],
      },
      { apiKey: auth.apiKey, reasoning: selected.thinkingLevel },
    );
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toMatchObject([{ type: "toolCall", name: "list", arguments: {} }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.subq.ai/v1/chat/completions");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer env-key");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "subq-savant-1.4",
      stream: true,
      max_tokens: 128_000,
      reasoning_effort: "max",
      messages: [{ role: "system" }, { role: "user" }],
      tools: [{ type: "function", function: { name: "list" } }],
    });
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("store");
  });

  it("keeps a custom subq provider until the user removes it", async () => {
    const detail = await upsertCustomProvider({
      provider: "subq",
      name: "Local SubQ",
      baseUrl: "https://local.example.test/v1",
      models: [{ id: "local", name: "Local model" }],
    });
    expect(detail.models.map((model) => model.id)).toEqual(["local"]);
    expect(findModel(modelId)).toBeUndefined();
    deleteCustomProvider("subq");
    expect(findModel(modelId)?.baseUrl).toBe("https://api.subq.ai/v1");
  });
});
