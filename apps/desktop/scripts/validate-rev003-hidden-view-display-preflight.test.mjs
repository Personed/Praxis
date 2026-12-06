import { expect, test } from "vitest";
import { validateRev003HiddenViewDisplayPreflight } from "./validate-rev003-hidden-view-display-preflight.mjs";

function canonical() {
  return {
    schemaVersion: 1,
    kind: "rev003-hidden-view-display-inducibility-preflight",
    mechanism: "productive_tauri_window_controls_reverse_rpc",
    windowManager: "openbox",
    displayServer: "xvfb",
    measuredAtExecution: true,
    allRequiredTransitionsConfirmed: true,
    completedBeforeScenarioMatrix: true,
    textualAssertionOnly: false,
    simulatedOrAssumedWindowState: false,
    operations: [
      ["minimize", { minimized: true, visible: true, focused: false }],
      ["restore", { minimized: false, visible: true, focused: true }],
      ["hide", { minimized: false, visible: false, focused: false }],
      ["show", { minimized: false, visible: true, focused: true }],
    ].map(([operation, observedState], index) => ({
      operation,
      independentObservable: "tauri_native_window_state_reverse_rpc",
      requestedAtUtc: `2026-12-06T12:00:0${index}.000Z`,
      confirmedAtUtc: `2026-12-06T12:00:0${index}.100Z`,
      observedState,
    })),
  };
}

test("display preflight accepts a factual minimize/restore/hide/show artifact", () => {
  expect(validateRev003HiddenViewDisplayPreflight(canonical())).toEqual({
    valid: true,
    errors: [],
  });
});

test("display preflight rejects textual or simulated window state", () => {
  const copy = canonical();
  copy.textualAssertionOnly = true;
  copy.simulatedOrAssumedWindowState = true;
  copy.completedBeforeScenarioMatrix = false;
  const result = validateRev003HiddenViewDisplayPreflight(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("textualAssertionOnly");
  expect(result.errors.join("\n")).toContain("simulatedOrAssumedWindowState");
  expect(result.errors.join("\n")).toContain("completedBeforeScenarioMatrix");
});

test("display preflight requires independent native state confirmation for every transition", () => {
  const copy = canonical();
  copy.operations[0].independentObservable = "workflow_log";
  copy.operations[2].observedState.visible = true;
  copy.operations[3].confirmedAtUtc = copy.operations[3].requestedAtUtc.replace(".000", ".000");
  copy.operations[1].confirmedAtUtc = "2026-12-06T11:59:59.000Z";
  const result = validateRev003HiddenViewDisplayPreflight(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("independentObservable");
  expect(result.errors.join("\n")).toContain("observedState.visible");
  expect(result.errors.join("\n")).toContain("must not precede requestedAtUtc");
});
