/** Pure previous-turn extraction shared with the Rust runtime foundation. */

/**
 * The previous exchange, for the intent gate only: the prior run's raw prompt and the
 * text of the agent's last reply. Lets "Fix it" after a pasted error, or "sim" after an
 * agent question, proceed without a clarifying question.
 */
export function previousIntentTurn(input: {
  previousUserPrompt: () => string | undefined;
  messages: readonly unknown[];
}): { userText?: string; assistantText?: string } {
  const turn: { userText?: string; assistantText?: string } = {};
  const userText = input.previousUserPrompt();
  if (userText) turn.userText = userText;
  const messages = input.messages as ReadonlyArray<{ role?: unknown; content?: unknown }>;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") break;
    if (message?.role !== "assistant") continue;
    const text = Array.isArray(message.content)
      ? message.content
          .map((part: { type?: unknown; text?: unknown }) =>
            part?.type === "text" && typeof part.text === "string" ? part.text : "",
          )
          .join("")
      : typeof message.content === "string"
        ? message.content
        : "";
    if (text.trim()) {
      turn.assistantText = text;
      break;
    }
  }
  return turn;
}
