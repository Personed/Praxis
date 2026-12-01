/**
 * Split newline-delimited host stdout into JSON lines. The terminal service
 * owns parsing/IO; this helper owns the chunk-boundary and blank-line rules.
 */
export function pushHostEventLines(
  buffer: string,
  chunk: string,
): { buffer: string; lines: string[] } {
  let rest = buffer + chunk;
  const lines: string[] = [];
  while (true) {
    const newlineIndex = rest.indexOf("\n");
    if (newlineIndex === -1) {
      break;
    }
    const line = rest.slice(0, newlineIndex).trim();
    rest = rest.slice(newlineIndex + 1);
    if (line) {
      lines.push(line);
    }
  }
  return { buffer: rest, lines };
}
