import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TerminalInfo } from "../../shared/contracts";
import {
  applyTerminalHostEvent,
  applyTerminalHostExit,
  type HostEvent,
  type TerminalHostEventEffects,
  type TerminalHostEventRecord,
} from "./terminal-host-events";

type FixtureRecord = TerminalHostEventRecord;
type ExpectedFixtureRecord = TerminalHostEventRecord & { id: string };

type Scenario = {
  name: string;
  infos: TerminalInfo[];
  steps: Array<{
    event: HostEvent;
    endedAt: string;
    expectedEffects: Omit<TerminalHostEventEffects, "prunedRecords" | "exitedRecords">;
  }>;
  expectedIds: string[];
  expectedRecords: ExpectedFixtureRecord[];
};

type Fixture = {
  scenarios: Scenario[];
  hostExit: {
    infos: TerminalInfo[];
    steps: Scenario["steps"];
    endedAt: string;
    expectedEffects: Scenario["steps"][number]["expectedEffects"];
    expectedIds: string[];
    expectedRecords: ExpectedFixtureRecord[];
  };
};

const fixture = JSON.parse(
  readFileSync("../../crates/modus-terminal-core/tests/fixtures/host-events.json", "utf8"),
) as Fixture;

function makeRecords(infos: TerminalInfo[]): Map<string, FixtureRecord> {
  return new Map(
    infos.map((info) => [
      info.id,
      { info: structuredClone(info), output: { text: "", produced: 0 }, exited: false },
    ]),
  );
}

function wireEffects<T extends TerminalHostEventRecord>(effects: TerminalHostEventEffects<T>) {
  const { exitedRecords: _exitedRecords, prunedRecords, ...wire } = effects;
  return { wire, prunedIds: prunedRecords.map((record) => record.info.id) };
}

function expectRecords(
  records: Map<string, FixtureRecord>,
  expectedIds: string[],
  expected: ExpectedFixtureRecord[],
) {
  expect([...records.keys()]).toEqual(expectedIds);
  for (const expectedRecord of expected) {
    const actual = records.get(expectedRecord.id);
    expect(actual).toBeDefined();
    expect({ info: actual?.info, output: actual?.output, exited: actual?.exited }).toEqual({
      info: expectedRecord.info,
      output: expectedRecord.output,
      exited: expectedRecord.exited,
    });
  }
}

describe("terminal host event Rust parity", () => {
  for (const scenario of fixture.scenarios) {
    it(`matches Rust for ${scenario.name}`, () => {
      const records = makeRecords(scenario.infos);
      for (const step of scenario.steps) {
        const actual = applyTerminalHostEvent(records, step.event, step.endedAt);
        const { wire, prunedIds } = wireEffects(actual);
        expect(wire).toEqual(step.expectedEffects);
        expect(prunedIds).toEqual(step.expectedEffects.pruned);
      }
      expectRecords(records, scenario.expectedIds, scenario.expectedRecords);
    });
  }

  it("matches Rust when the host itself exits", () => {
    const records = makeRecords(fixture.hostExit.infos);
    for (const step of fixture.hostExit.steps) {
      applyTerminalHostEvent(records, step.event, step.endedAt);
    }
    const actual = applyTerminalHostExit(records, fixture.hostExit.endedAt);
    const { wire, prunedIds } = wireEffects(actual);
    expect(wire).toEqual(fixture.hostExit.expectedEffects);
    expect(prunedIds).toEqual(fixture.hostExit.expectedEffects.pruned);
    expectRecords(records, fixture.hostExit.expectedIds, fixture.hostExit.expectedRecords);
  });
});
