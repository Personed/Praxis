import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEventItem } from "../../../../shared/agent-events";
import type { RunSource, RunSourcesSnapshot } from "../sources/runSources";
import {
  attachTurnActions,
  buildBlocks,
  buildVisibleTimelineBlocks,
  latestTodosBlock,
  pinnedTodosForRunCard,
  type TimelineBlock,
} from "./Timeline";

type SnapshotInput = {
  requestedRunIds: string[];
  loadingRunIds: string[];
  failedRunIds: string[];
  sourcesByRun: Record<string, RunSource[]>;
};

type CaseInput = {
  events?: AgentEventItem[];
  completeRunSources?: SnapshotInput;
  blocks?: TimelineBlock[];
};

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: CaseInput; expected: unknown }[];
};

function snapshot(input: SnapshotInput | undefined): RunSourcesSnapshot | undefined {
  if (!input) return undefined;
  return {
    requestedRunIds: new Set(input.requestedRunIds),
    loadingRunIds: new Set(input.loadingRunIds),
    failedRunIds: new Set(input.failedRunIds),
    sourcesByRun: new Map(Object.entries(input.sourcesByRun)),
  };
}

function runTimelineBlocksCase(operation: string, input: CaseInput): unknown {
  const events = input.events ?? [];
  if (operation === "build-blocks") return buildBlocks(events, snapshot(input.completeRunSources));
  if (operation === "build-visible-blocks") {
    return buildVisibleTimelineBlocks(events, snapshot(input.completeRunSources));
  }
  if (operation === "attach-turn-actions") return attachTurnActions(input.blocks ?? []);
  if (operation === "latest-todos") return latestTodosBlock(events) ?? null;
  if (operation === "pinned-todos") return pinnedTodosForRunCard(events) ?? null;
  throw new Error(`unknown operation ${operation}`);
}

describe("timeline blocks shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/timeline-blocks.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(runTimelineBlocksCase(testCase.operation, testCase.input)).toEqual(testCase.expected);
    });
  }
});
