import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-processes-core/tests/fixtures/managed-process-cases.json";
import {
  appToManaged,
  selectManagedProcesses,
  terminalLabel,
  terminalToManaged,
} from "./managed-process-map";

function expectJson(actual: unknown, expected: unknown, label: string): void {
  expect(actual, label).toEqual(expected);
  expect(JSON.stringify(actual), `${label} key order`).toBe(JSON.stringify(expected));
}

describe("managed process Rust parity fixtures", () => {
  it("matches pure mapping and selection transformations", () => {
    for (const c of cases.labels) expect(terminalLabel(c.input as never)).toBe(c.output);
    for (const c of cases.terminalMappings)
      expectJson(terminalToManaged(c.input as never), c.output, "terminal mapping");
    for (const c of cases.appMappings)
      expectJson(appToManaged(c.input as never), c.output, "app mapping");
    for (const c of cases.selections) {
      const selected = selectManagedProcesses(c.all as never, c.query as never);
      expect(
        selected.map((process) => process.id),
        c.name,
      ).toEqual(c.ids);
    }
    for (const c of cases.sourceSelections) {
      const all = [
        ...c.terminals.map((terminal) => terminalToManaged(terminal as never)),
        ...c.apps.map((app) => appToManaged(app as never)),
      ];
      const selected = selectManagedProcesses(all, c.query as never);
      expect(
        selected.map((process) => process.id),
        c.name,
      ).toEqual(c.ids);
    }
  });
});
