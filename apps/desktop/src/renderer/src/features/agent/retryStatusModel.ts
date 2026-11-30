/** Seconds-and-attempt suffix shown by the non-fatal retry status line. */
export function retryStatusInfo(
  nextAt: number,
  now: number,
  attempt: number,
  maxAttempts: number,
): string {
  const seconds = Math.max(0, Math.round((nextAt - now) / 1000));
  const countdown = seconds > 0 ? `in ${seconds}s` : "";
  return [countdown, `attempt ${attempt}/${maxAttempts}`].filter(Boolean).join(" · ");
}

/** Stable text rendered inside WorkingText for the retry line. */
export function retryStatusWorkingLabel(info: string): string {
  return `retrying${info ? ` · ${info}` : ""}`;
}
