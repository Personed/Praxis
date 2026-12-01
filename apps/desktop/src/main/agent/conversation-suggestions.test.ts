import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../shared/contracts";
import {
  buildConversationSuggestionsPrompt,
  CONVERSATION_SUGGESTIONS_SYSTEM_PROMPT,
  type ConversationSuggestionCompleter,
  conversationTranscriptFromEvents,
  generateConversationSuggestions,
  parseConversationSuggestions,
} from "./conversation-suggestions";

function item(event: AgentEvent) {
  return { event };
}

function messageStream(input: {
  messageId: string;
  role: "assistant" | "user";
  text: string;
  sessionId?: string;
}) {
  const sessionId = input.sessionId ?? "s";
  return [
    item({
      type: "message.started",
      sessionId,
      messageId: input.messageId,
      role: input.role,
    }),
    item({
      type: "message.delta",
      sessionId,
      messageId: input.messageId,
      delta: input.text,
    }),
    item({ type: "message.completed", sessionId, messageId: input.messageId }),
  ];
}

function completer(reply: string | Error) {
  return vi.fn<ConversationSuggestionCompleter>(async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
}

describe("conversation suggestions", () => {
  it("rebuilds the bounded visible transcript from folded message streams", () => {
    const events = [
      ...messageStream({ messageId: "u1", role: "user", text: "Fix the flaky test" }),
      ...messageStream({ messageId: "a1", role: "assistant", text: "I fixed the wait condition." }),
      ...messageStream({ messageId: "u2", role: "user", text: "Now check coverage" }),
    ];

    expect(conversationTranscriptFromEvents(events)).toEqual([
      { messageId: "u1", role: "user", text: "Fix the flaky test" },
      { messageId: "a1", role: "assistant", text: "I fixed the wait condition." },
      { messageId: "u2", role: "user", text: "Now check coverage" },
    ]);
  });

  it("builds a transcript prompt for the model", () => {
    const prompt = buildConversationSuggestionsPrompt([
      { messageId: "u", role: "user", text: "Migrate this module" },
      { messageId: "a", role: "assistant", text: "The module is migrated." },
    ]);

    expect(prompt).toContain("User: Migrate this module");
    expect(prompt).toContain("Assistant: The module is migrated.");
    expect(prompt).toContain("Suggest the next user prompts now.");
  });

  it("parses fenced model JSON into bounded unique suggestions", () => {
    expect(
      parseConversationSuggestions(
        '```json\n[{"label":"Add tests","prompt":"Add regression tests for the fix."},{"label":"Review edge cases","prompt":"Review edge cases in the parser."}]\n```',
      ),
    ).toEqual([
      { id: "suggestion-1", label: "Add tests", prompt: "Add regression tests for the fix." },
      {
        id: "suggestion-2",
        label: "Review edge cases",
        prompt: "Review edge cases in the parser.",
      },
    ]);
  });

  it.each([
    ["invalid JSON", "not json"],
    ["missing prompt", '[{"label":"Continue"}]'],
    ["empty prompt", '[{"label":"Continue","prompt":"  "}]'],
    ["duplicate prompts", '[{"label":"A","prompt":"Same"},{"label":"B","prompt":"Same"}]'],
  ])("rejects %s without static fallback", (_label, reply) => {
    expect(parseConversationSuggestions(reply)).toBeUndefined();
  });

  it("asks the session model and returns only model-generated suggestions", async () => {
    const complete = completer(
      '[{"label":"Run tests","prompt":"Run the focused tests now."},{"label":"Inspect diff","prompt":"Inspect the diff for regressions."}]',
    );
    const events = messageStream({ messageId: "a", role: "assistant", text: "Implemented." });

    await expect(
      generateConversationSuggestions({ modelId: "openai/gpt-5", events, complete }),
    ).resolves.toEqual([
      { id: "suggestion-1", label: "Run tests", prompt: "Run the focused tests now." },
      { id: "suggestion-2", label: "Inspect diff", prompt: "Inspect the diff for regressions." },
    ]);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "openai/gpt-5",
        systemPrompt: CONVERSATION_SUGGESTIONS_SYSTEM_PROMPT,
      }),
    );
  });

  it("returns no chips when the provider fails or output is malformed", async () => {
    const events = messageStream({ messageId: "a", role: "assistant", text: "Implemented." });

    await expect(
      generateConversationSuggestions({
        modelId: "openai/gpt-5",
        events,
        complete: completer(new Error("provider failed")),
      }),
    ).resolves.toEqual([]);
    await expect(
      generateConversationSuggestions({
        modelId: "openai/gpt-5",
        events,
        complete: completer("not json"),
      }),
    ).resolves.toEqual([]);
  });
});
