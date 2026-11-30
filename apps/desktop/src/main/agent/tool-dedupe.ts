/** Pure tool-definition helpers shared with the Rust runtime foundation. */

/** Dedupe tool definitions by name (chat + plan custom-tool sets overlap). */
export function dedupeToolsByName<T extends { name: string }>(tools: T[]): T[] {
  const byName = new Map<string, T>();
  for (const tool of tools) {
    byName.set(tool.name, tool);
  }
  return [...byName.values()];
}
