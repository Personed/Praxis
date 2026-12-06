#!/usr/bin/env node
import { readFileSync } from "node:fs";

const requiredOperations = [
  ["minimize", "minimized", true],
  ["restore", "minimized", false],
  ["hide", "visible", false],
  ["show", "visible", true],
];

function timestampMs(value) {
  if (typeof value !== "string" || value.length === 0) return Number.NaN;
  return Date.parse(value);
}

export function validateRev003HiddenViewDisplayPreflight(document) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (document?.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (document?.kind !== "rev003-hidden-view-display-inducibility-preflight")
    fail("kind must be rev003-hidden-view-display-inducibility-preflight");
  if (document?.mechanism !== "productive_tauri_window_controls_reverse_rpc")
    fail("mechanism must be productive_tauri_window_controls_reverse_rpc");
  if (typeof document?.windowManager !== "string" || document.windowManager.length === 0)
    fail("windowManager must identify the factual window manager");
  if (document?.displayServer !== "xvfb" && document?.displayServer !== "nested_compositor")
    fail("displayServer must be xvfb or nested_compositor");
  if (document?.measuredAtExecution !== true) fail("measuredAtExecution must remain true");
  if (document?.allRequiredTransitionsConfirmed !== true)
    fail("allRequiredTransitionsConfirmed must remain true");
  if (document?.completedBeforeScenarioMatrix !== true)
    fail("completedBeforeScenarioMatrix must remain true");
  if (document?.textualAssertionOnly !== false) fail("textualAssertionOnly must remain false");
  if (document?.simulatedOrAssumedWindowState !== false)
    fail("simulatedOrAssumedWindowState must remain false");

  const operations = document?.operations;
  if (!Array.isArray(operations) || operations.length !== requiredOperations.length) {
    fail("operations must contain minimize, restore, hide and show exactly once");
  } else {
    for (const [index, [operation, stateKey, expected]] of requiredOperations.entries()) {
      const entry = operations[index];
      const label = `operations[${index}]`;
      if (entry?.operation !== operation) {
        fail(`${label}.operation must be ${operation}`);
        continue;
      }
      if (entry?.independentObservable !== "tauri_native_window_state_reverse_rpc")
        fail(`${label}.independentObservable must be the native window reverse-RPC state`);
      if (entry?.observedState?.[stateKey] !== expected)
        fail(`${label}.observedState.${stateKey} must be ${expected}`);
      const requestedAt = timestampMs(entry?.requestedAtUtc);
      const confirmedAt = timestampMs(entry?.confirmedAtUtc);
      if (!Number.isFinite(requestedAt) || !Number.isFinite(confirmedAt))
        fail(`${label} requires factual requestedAtUtc/confirmedAtUtc timestamps`);
      else if (confirmedAt < requestedAt)
        fail(`${label}.confirmedAtUtc must not precede requestedAtUtc`);
    }
  }
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error("usage: node validate-rev003-hidden-view-display-preflight.mjs PREFLIGHT.json");
    process.exit(2);
  }
  const result = validateRev003HiddenViewDisplayPreflight(JSON.parse(readFileSync(input, "utf8")));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
