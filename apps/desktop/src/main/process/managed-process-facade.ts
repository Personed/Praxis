import type { ManagedProcessInfo, TerminalInfo } from "../../shared/contracts";
import { terminalReverseOperationsFromEnv } from "../terminal/terminal-reverse-owner";
import { killTerminal, listTerminals } from "../terminal/terminal-service";
import { isAppId, killApp, listApps } from "./app-process-service";
import {
  appToManaged,
  type ManagedProcessQuery,
  selectManagedProcesses,
  terminalToManaged,
} from "./managed-process-map";

/**
 * Facade over the terminal and app registries: the single read/terminate entry
 * point for the unified managed-process model. The renderer (composer bar +
 * terminal panel) talks only to this facade through IPC, so both UIs render one
 * shape and a new process kind is added by merging one more `listX().map(...)`
 * here — never by touching the UIs.
 */

/**
 * The managed processes matching a query, newest last. Gathers the live records
 * from both registries and delegates all filtering/sorting to the pure
 * `selectManagedProcesses`: scope isolation (agent → session, user → workspace)
 * plus the optional `origin` predicate the composer bar uses to show only what
 * the agent is running.
 */
export async function listManagedProcesses(
  query: ManagedProcessQuery,
): Promise<ManagedProcessInfo[]> {
  const reverse = terminalReverseOperationsFromEnv();
  const terminals = reverse ? await reverse.listTerminals<TerminalInfo>() : listTerminals();
  const all: ManagedProcessInfo[] = [
    ...terminals.map(terminalToManaged),
    ...listApps().map(appToManaged),
  ];
  return selectManagedProcesses(all, query);
}

/**
 * Terminate a managed process by id, dispatching to the registry that owns it.
 * Returns false when the id is unknown to either registry. For terminals, true
 * means the host accepted the kill request; it does not wait for process exit.
 * App-process termination returns true only after the platform backend confirms
 * the scoped termination operation.
 */
export async function killManagedProcess(id: string): Promise<boolean> {
  if (isAppId(id)) {
    return killApp(id);
  }
  const reverse = terminalReverseOperationsFromEnv();
  if (reverse) {
    const terminals = await reverse.listTerminals<TerminalInfo>();
    if (!terminals.some((terminal) => terminal.id === id)) {
      return false;
    }
    await reverse.killTerminal(id);
    return true;
  }
  if (listTerminals().some((terminal) => terminal.id === id)) {
    killTerminal(id);
    return true;
  }
  return false;
}
