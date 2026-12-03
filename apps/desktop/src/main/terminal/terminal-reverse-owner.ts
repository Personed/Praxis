/**
 * Lazily connects agent terminal tools to the Rust terminal owner when the
 * embedding host supplies reverse-RPC coordinates. Without those environment
 * variables the existing in-process TypeScript terminal service remains the
 * implementation, so this module is inert until production activation.
 */

import { ReverseRpcClient } from "../../sidecar/reverse-rpc";
import { TerminalReverseOperations } from "../../sidecar/terminal-reverse";
import { publishManagedProcessChange } from "../process/managed-process-bus";
import {
  recordTerminalLifecycleError,
  recordTerminalLifecycleResult,
} from "./terminal-rollout-diagnostics";

const LIFECYCLE_TIMEOUT_MS = 30_000;
const LIFECYCLE_MIN_BACKOFF_MS = 250;
const LIFECYCLE_MAX_BACKOFF_MS = 2_000;

type LifecycleLoopState = {
  operations: TerminalReverseOperations;
  cursor?: number;
  failures: number;
};

// Captured before electron-shim scrubs the process environment: the reverse-RPC
// token is a bearer credential and must not be inherited by terminal children.
const STARTUP_REVERSE_PORT = process.env.MODUS_TERMINAL_REVERSE_PORT;
const STARTUP_REVERSE_TOKEN = process.env.MODUS_TERMINAL_REVERSE_TOKEN;

let cachedKey: string | undefined;
let cachedOperations: TerminalReverseOperations | undefined;
const lifecycleLoops = new Map<string, LifecycleLoopState>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function lifecycleBackoffMs(failures: number): number {
  return Math.min(LIFECYCLE_MAX_BACKOFF_MS, LIFECYCLE_MIN_BACKOFF_MS * 2 ** Math.min(failures, 3));
}

function startLifecycleBridge(key: string, operations: TerminalReverseOperations): void {
  if (lifecycleLoops.get(key)?.operations === operations) return;
  const state: LifecycleLoopState = { operations, failures: 0 };
  lifecycleLoops.set(key, state);
  void (async () => {
    try {
      while (cachedKey === key && cachedOperations === operations) {
        try {
          const result = await operations.lifecycleEvents({
            ...(state.cursor === undefined ? {} : { sinceGeneration: state.cursor }),
            timeoutMs: LIFECYCLE_TIMEOUT_MS,
          });
          if (cachedKey !== key || cachedOperations !== operations) break;
          const previousCursor = state.cursor;
          const recovered = state.failures > 0;
          state.failures = 0;
          state.cursor = result.generation;
          let publishKind: "none" | "initial" | "subsequent" = "none";
          if (previousCursor === undefined) {
            // The first response is also a synchronization point: the owner may
            // already have registered renderer-created terminals before this
            // bridge connected. Invalidate once so consumers observe that state.
            publishKind = "initial";
            publishManagedProcessChange();
          } else if (result.changed || result.generation !== previousCursor) {
            publishKind = "subsequent";
            publishManagedProcessChange();
          }
          recordTerminalLifecycleResult({
            generation: result.generation,
            changed: result.changed,
            publishKind,
            recovered,
            initialSync: previousCursor === undefined,
          });
        } catch (error) {
          if (cachedKey !== key || cachedOperations !== operations) break;
          state.failures += 1;
          const backoffMs = lifecycleBackoffMs(state.failures);
          recordTerminalLifecycleError(error, backoffMs);
          await delay(backoffMs);
        }
      }
    } finally {
      if (lifecycleLoops.get(key) === state) lifecycleLoops.delete(key);
    }
  })();
}

export function terminalReverseEndpointFromEnv(
  portValue: string | undefined,
  token: string | undefined,
): { port: number; token: string } | undefined {
  if (!portValue || !token) return undefined;
  const port = Number(portValue);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid MODUS_TERMINAL_REVERSE_PORT: ${portValue}`);
  }
  return { port, token };
}

export function terminalReverseOperationsFromEnv(): TerminalReverseOperations | undefined {
  const endpoint = terminalReverseEndpointFromEnv(STARTUP_REVERSE_PORT, STARTUP_REVERSE_TOKEN);
  if (!endpoint) {
    if (cachedOperations) {
      cachedOperations.close();
      cachedKey = undefined;
      cachedOperations = undefined;
    }
    return undefined;
  }
  const { port, token } = endpoint;
  const key = `${port}:${token}`;
  if (!cachedOperations || cachedKey !== key) {
    const previousOperations = cachedOperations;
    cachedKey = key;
    cachedOperations = new TerminalReverseOperations(new ReverseRpcClient({ port, token }));
    previousOperations?.close();
    startLifecycleBridge(key, cachedOperations);
  }
  return cachedOperations;
}
