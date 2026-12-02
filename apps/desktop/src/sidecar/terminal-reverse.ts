/**
 * Narrow terminal operations exposed to Node-side agent tools through
 * reverse RPC. The Rust terminal owner is authoritative; this adapter only
 * preserves the operation names and result shapes needed by the compatibility
 * layer.
 */
import { recordTerminalRoute } from "../main/terminal/terminal-rollout-diagnostics";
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
  constructor(private readonly client: ReverseRpcClient) {}

  runAgentCommand<T>(input: TerminalReverseRunInput, signal?: AbortSignal): Promise<T> {
    recordTerminalRoute("rust-reverse", "run");
    return this.client.invoke<T>("terminal.run", input, signal);
  }

  async readTerminal<T>(
    input: TerminalReverseReadInput,
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    recordTerminalRoute("rust-reverse", "read");
    const value = await this.client.invoke<T | null>("terminal.read", input, signal);
    return value ?? undefined;
  }

  listTerminals<T>(signal?: AbortSignal): Promise<T[]> {
    recordTerminalRoute("rust-reverse", "list");
    return this.client.invoke<T[]>("terminal.list", {}, signal);
  }

  summarizeTerminals(input: TerminalSummarizeInput, signal?: AbortSignal): Promise<string> {
    recordTerminalRoute("rust-reverse", "summarize");
    return this.client.invoke<string>("terminal.summarize", input, signal);
  }

  lifecycleEvents(
    input: TerminalLifecycleEventsInput,
    signal?: AbortSignal,
  ): Promise<TerminalLifecycleEventsResult> {
    recordTerminalRoute("rust-reverse", "lifecycle");
    return this.client.invoke<TerminalLifecycleEventsResult>(
      "terminal.lifecycle_events",
      input,
      signal,
    );
  }

  async renderTerminal(terminalId: string, signal?: AbortSignal): Promise<string | undefined> {
    recordTerminalRoute("rust-reverse", "render");
    const value = await this.client.invoke<string | null>(
      "terminal.render",
      { terminalId },
      signal,
    );
    return value ?? undefined;
  }

  async writeTerminal(terminalId: string, data: string, signal?: AbortSignal): Promise<void> {
    recordTerminalRoute("rust-reverse", "write");
    await this.client.invoke("terminal.write", { terminalId, data }, signal);
  }

  killTerminal(terminalId: string, signal?: AbortSignal): Promise<boolean> {
    recordTerminalRoute("rust-reverse", "kill");
    return this.client.invoke<boolean>("terminal.kill", { terminalId }, signal);
  }

  close(): void {
    this.client.close();
  }
}
