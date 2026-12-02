/**
 * Narrow terminal operations exposed to Node-side agent tools through
 * reverse RPC. The Rust terminal owner is authoritative; this adapter only
 * preserves the operation names and result shapes needed by the compatibility
 * layer.
 */

import {
  recordTerminalReverseOperationResult,
  recordTerminalRoute,
  type TerminalOperation,
} from "../main/terminal/terminal-rollout-diagnostics";
import { TerminalInputCodec } from "../shared/terminal-input-codec";
import type { ReverseRpcClient } from "./reverse-rpc";

export type TerminalReverseRunInput = Record<string, unknown>;
export type TerminalReverseReadInput = Record<string, unknown>;

export type TerminalLifecycleEventsInput = {
  sinceGeneration?: number;
  timeoutMs?: number;
};

export type TerminalLifecycleEventsResult = {
  generation: number;
  changed: boolean;
};

export type TerminalSummarizeInput = {
  sessionId?: string;
  workspaceId?: string;
};

export class TerminalReverseOperations {
  private readonly inputCodecs = new Map<string, TerminalInputCodec>();

  constructor(private readonly client: ReverseRpcClient) {}

  private async invokeWithDiagnostics<T>(
    operation: TerminalOperation,
    rpcOperation: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      const value = await this.client.invoke<T>(rpcOperation, input, signal);
      recordTerminalReverseOperationResult(operation, "success");
      return value;
    } catch (error) {
      const outcome = error instanceof Error && error.name === "AbortError" ? "abort" : "failure";
      recordTerminalReverseOperationResult(operation, outcome, error);
      throw error;
    }
  }

  runAgentCommand<T>(input: TerminalReverseRunInput, signal?: AbortSignal): Promise<T> {
    recordTerminalRoute("rust-reverse", "run");
    return this.invokeWithDiagnostics("run", "terminal.run", input, signal);
  }

  async readTerminal<T>(
    input: TerminalReverseReadInput,
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    recordTerminalRoute("rust-reverse", "read");
    const value = await this.invokeWithDiagnostics<T | null>(
      "read",
      "terminal.read",
      input,
      signal,
    );
    return value ?? undefined;
  }

  listTerminals<T>(signal?: AbortSignal): Promise<T[]> {
    recordTerminalRoute("rust-reverse", "list");
    return this.invokeWithDiagnostics("list", "terminal.list", {}, signal);
  }

  summarizeTerminals(input: TerminalSummarizeInput, signal?: AbortSignal): Promise<string> {
    recordTerminalRoute("rust-reverse", "summarize");
    return this.invokeWithDiagnostics("summarize", "terminal.summarize", input, signal);
  }

  lifecycleEvents(
    input: TerminalLifecycleEventsInput,
    signal?: AbortSignal,
  ): Promise<TerminalLifecycleEventsResult> {
    recordTerminalRoute("rust-reverse", "lifecycle");
    return this.invokeWithDiagnostics("lifecycle", "terminal.lifecycle_events", input, signal);
  }

  async renderTerminal(terminalId: string, signal?: AbortSignal): Promise<string | undefined> {
    recordTerminalRoute("rust-reverse", "render");
    const value = await this.invokeWithDiagnostics<string | null>(
      "render",
      "terminal.render",
      { terminalId },
      signal,
    );
    return value ?? undefined;
  }

  async writeTerminal(terminalId: string, data: string, signal?: AbortSignal): Promise<void> {
    recordTerminalRoute("rust-reverse", "write");
    let codec = this.inputCodecs.get(terminalId);
    if (!codec) {
      codec = new TerminalInputCodec();
      this.inputCodecs.set(terminalId, codec);
    }
    const encoded = codec.encode(data);
    if (encoded.length === 0) return;
    await this.invokeWithDiagnostics(
      "write",
      "terminal.write",
      { terminalId, data: encoded },
      signal,
    );
  }

  killTerminal(terminalId: string, signal?: AbortSignal): Promise<boolean> {
    recordTerminalRoute("rust-reverse", "kill");
    return this.invokeWithDiagnostics("kill", "terminal.kill", { terminalId }, signal);
  }

  close(): void {
    this.client.close();
  }
}
