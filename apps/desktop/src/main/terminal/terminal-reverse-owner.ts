/**
 * Lazily connects agent terminal tools to the Rust terminal owner when the
 * embedding host supplies reverse-RPC coordinates. Without those environment
 * variables the existing in-process TypeScript terminal service remains the
 * implementation, so this module is inert until production activation.
 */
import { ReverseRpcClient } from "../../sidecar/reverse-rpc";
import { TerminalReverseOperations } from "../../sidecar/terminal-reverse";

let cachedKey: string | undefined;
let cachedOperations: TerminalReverseOperations | undefined;

export function terminalReverseOperationsFromEnv(): TerminalReverseOperations | undefined {
  const portValue = process.env.MODUS_TERMINAL_REVERSE_PORT;
  const token = process.env.MODUS_TERMINAL_REVERSE_TOKEN;
  if (!portValue || !token) {
    return undefined;
  }
  const port = Number(portValue);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid MODUS_TERMINAL_REVERSE_PORT: ${portValue}`);
  }
  const key = `${port}:${token}`;
  if (!cachedOperations || cachedKey !== key) {
    cachedKey = key;
    cachedOperations = new TerminalReverseOperations(new ReverseRpcClient({ port, token }));
  }
  return cachedOperations;
}
