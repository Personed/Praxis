/** Reverse-RPC client for the production Rust SEC-03 CDP decision contract. */

import { capturedCdpPolicyReverseEnv } from "../../../sidecar/electron-shim";
import { ReverseRpcClient } from "../../../sidecar/reverse-rpc";

export type CdpRustDecision = {
  allowed: boolean;
  reason: string;
  readOnly: boolean;
};

export type CdpRustDecisionInput = {
  method: string;
  params: Record<string, unknown>;
  target: {
    tabId: string;
    targetId: string;
    sessionId?: string;
    rootSessionId: string;
    frameId?: string;
  };
  caller: {
    surface: "agent";
    toolName?: string;
    agentSessionId?: string;
  };
  protocol: {
    chromiumVersion: string;
  };
};

export class CdpRustDecisionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CdpRustDecisionUnavailableError";
  }
}

let cachedKey: string | undefined;
let cachedClient: ReverseRpcClient | undefined;

function endpointFromCapturedEnv(): { port: number; token: string } {
  const captured = capturedCdpPolicyReverseEnv();
  if (!captured.port || !captured.token) {
    throw new CdpRustDecisionUnavailableError(
      "Rust CDP policy bridge is not configured for this sidecar.",
    );
  }
  const port = Number(captured.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new CdpRustDecisionUnavailableError(
      `Rust CDP policy bridge port is invalid: ${captured.port}`,
    );
  }
  return { port, token: captured.token };
}

function client(): ReverseRpcClient {
  const endpoint = endpointFromCapturedEnv();
  const key = `${endpoint.port}:${endpoint.token}`;
  if (!cachedClient || cachedKey !== key) {
    cachedClient?.close();
    cachedKey = key;
    cachedClient = new ReverseRpcClient(endpoint);
  }
  return cachedClient;
}

function isDecision(value: unknown): value is CdpRustDecision {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const decision = value as Record<string, unknown>;
  return (
    typeof decision.allowed === "boolean" &&
    typeof decision.reason === "string" &&
    decision.reason.length > 0 &&
    typeof decision.readOnly === "boolean"
  );
}

/** Ask the Rust host for the authoritative admission decision; callers fail closed on throw. */
export async function decideCdpInputWithRust(
  input: CdpRustDecisionInput,
  signal?: AbortSignal,
): Promise<CdpRustDecision> {
  try {
    const value = await client().invoke<unknown>("cdp_policy.decide", input, signal);
    if (!isDecision(value)) {
      throw new CdpRustDecisionUnavailableError(
        "Rust CDP policy bridge returned a malformed decision.",
      );
    }
    return value;
  } catch (error) {
    if (error instanceof CdpRustDecisionUnavailableError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    throw new CdpRustDecisionUnavailableError(
      `Rust CDP policy bridge is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Test hook: close the cached loopback connection without exposing credentials. */
export function closeCdpPolicyReverseClient(): void {
  cachedClient?.close();
  cachedClient = undefined;
  cachedKey = undefined;
}
