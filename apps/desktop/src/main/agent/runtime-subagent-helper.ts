import {
  listAgentEventRawPage,
  listAgentRunMessagePage,
  MAX_AGENT_EVENT_PAGE_SIZE,
} from "./agent-event-store";
import { assistantOutputFromEventPages } from "./assistant-output";

export { escapeContextText, isSubagentBusy } from "./stream-event-projection";
export { composeSubagentPrompt } from "./subagent-prompt";

export const MAX_SUBAGENTS_PER_SESSION = 6;
export const MAX_WAIT_MEMORY_CANDIDATES = 8;
export const WAIT_MEMORY_CLAIM_CHARS = 320;
export const MAX_WAIT_CODEGRAPH_DISCOVERIES = 50;

export function lastAssistantOutput(sessionId: string): string | undefined {
  function* pages() {
    let afterCursor = 0;
    let snapshotCursor: number | undefined;
    while (true) {
      const page = listAgentEventRawPage(sessionId, {
        afterCursor,
        limit: MAX_AGENT_EVENT_PAGE_SIZE,
        ...(snapshotCursor === undefined ? {} : { snapshotCursor }),
      });
      snapshotCursor = page.snapshotCursor;
      yield page.events.map(({ event }) => event);
      if (!page.hasMore || page.nextCursor === undefined) break;
      afterCursor = page.nextCursor;
    }
  }
  return assistantOutputFromEventPages(pages());
}

/**
 * Reconstruct one run's final assistant message from bounded, run-scoped pages.
 */
export function runAssistantOutput(sessionId: string, runId: string): string | undefined {
  function* pages() {
    let afterCursor = 0;
    let snapshotCursor: number | undefined;
    while (true) {
      const page = listAgentRunMessagePage(sessionId, runId, {
        afterCursor,
        limit: MAX_AGENT_EVENT_PAGE_SIZE,
        ...(snapshotCursor === undefined ? {} : { snapshotCursor }),
      });
      snapshotCursor = page.snapshotCursor;
      yield page.events.map(({ event }) => event);
      if (!page.hasMore || page.nextCursor === undefined) break;
      afterCursor = page.nextCursor;
    }
  }
  return assistantOutputFromEventPages(pages());
}
