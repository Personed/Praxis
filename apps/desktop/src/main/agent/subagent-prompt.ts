/** Pure subagent prompt composition shared with the Rust runtime foundation. */

export function composeSubagentPrompt(input: {
  prompt: string;
  subagent?: { name: string; body: string };
}): string {
  const body = input.subagent?.body.trim();
  if (!body) {
    return input.prompt;
  }
  return [
    `<subagent_definition name="${input.subagent?.name}">`,
    body,
    "</subagent_definition>",
    "",
    "<task>",
    input.prompt,
    "</task>",
  ].join("\n");
}
