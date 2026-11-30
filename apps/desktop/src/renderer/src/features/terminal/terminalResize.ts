/** Renderer-side clamp matching the terminal:resize IPC schema. */
export function terminalResizeDimensions(
  cols: number,
  rows: number,
): { cols: number; rows: number } {
  const clampInt = (value: number, min: number, max: number): number =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : min;
  return {
    cols: clampInt(cols, 20, 500),
    rows: clampInt(rows, 5, 200),
  };
}
