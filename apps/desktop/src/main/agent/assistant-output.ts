/** Pure assistant output projection shared with the Rust runtime foundation. */

type AssistantOutputEvent = {
  type?: unknown;
  role?: unknown;
  messageId?: unknown;
  delta?: unknown;
};

/** Reconstructs the newest assistant message from ordered event pages. */
export function assistantOutputFromEventPages(
  pages: Iterable<readonly AssistantOutputEvent[]>,
): string | undefined {
  let lastAssistantMessageId: unknown;
  let lastAssistantText = "";
  for (const events of pages) {
    for (const event of events) {
      if (event.type === "message.started" && event.role === "assistant") {
        lastAssistantMessageId = event.messageId;
        lastAssistantText = "";
      } else if (event.type === "message.delta" && event.messageId === lastAssistantMessageId) {
        lastAssistantText += String(event.delta);
      }
    }
  }
  const output = lastAssistantMessageId ? lastAssistantText.trim() : "";
  return output || undefined;
}
