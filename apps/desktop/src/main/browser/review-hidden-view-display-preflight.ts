import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
  getNativeWindowState,
  hideNativeWindow,
  minimizeNativeWindow,
  type NativeWindowState,
  restoreNativeWindow,
  showNativeWindow,
} from "../../sidecar/window-controls-reverse";
import { infrastructureInconclusive } from "./review-hidden-control-error";

export const hiddenViewDisplayPreflightArtifactPath =
  "supporting/display-inducibility-preflight.json";

type WindowAction = "minimize" | "restore" | "hide" | "show";

type DisplayPreflightDeps = {
  control?(action: WindowAction): Promise<void>;
  getState?(): Promise<NativeWindowState>;
  detectEnvironment?(): Promise<{ windowManager: string; displayServer: "xvfb" }>;
  timeoutMs?: number;
  pollIntervalMs?: number;
};

const execFileAsync = promisify(execFile);

function parseDisplayNumber(display: string | undefined): number | undefined {
  const match = /^:(\d+)(?:\.\d+)?$/.exec(display ?? "");
  return match ? Number(match[1]) : undefined;
}

async function xvfbOwnsDisplay(displayNumber: number): Promise<boolean> {
  if (process.platform !== "linux") return false;
  const wanted = `:${displayNumber}`;
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmdline = await readFile(join("/proc", entry, "cmdline"), "utf8");
      const parts = cmdline.split("\0").filter(Boolean);
      if (
        parts.some((part) => part.endsWith("Xvfb") || part === "Xvfb") &&
        parts.includes(wanted)
      ) {
        return true;
      }
    } catch {
      // Processes can exit while /proc is being scanned.
    }
  }
  return false;
}

async function xprop(argumentsList: string[]): Promise<string> {
  const { stdout } = await execFileAsync("xprop", argumentsList, { encoding: "utf8" });
  return stdout;
}

async function detectEnvironment(): Promise<{ windowManager: string; displayServer: "xvfb" }> {
  const displayNumber = parseDisplayNumber(process.env.DISPLAY);
  if (displayNumber === undefined || !(await xvfbOwnsDisplay(displayNumber))) {
    throw infrastructureInconclusive(
      "display preflight cannot factually confirm an Xvfb server for the active DISPLAY",
    );
  }
  const rootCheck = await xprop(["-root", "_NET_SUPPORTING_WM_CHECK"]).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `display preflight cannot read the EWMH window-manager owner: ${detail}`,
    );
  });
  const windowId = /window id # (0x[0-9a-fA-F]+)/.exec(rootCheck)?.[1];
  if (!windowId) {
    throw infrastructureInconclusive(
      "display preflight cannot identify the factual EWMH window-manager window",
    );
  }
  const nameResult = await xprop(["-id", windowId, "_NET_WM_NAME"]).catch(() => "");
  const windowManager = /"([^"]+)"\s*$/.exec(nameResult.trim())?.[1];
  if (!windowManager) {
    throw infrastructureInconclusive(
      "display preflight cannot identify the factual EWMH window-manager name",
    );
  }
  return { windowManager, displayServer: "xvfb" };
}

function productionControl(action: WindowAction): Promise<void> {
  if (action === "minimize") return minimizeNativeWindow();
  if (action === "restore") return restoreNativeWindow();
  if (action === "hide") return hideNativeWindow();
  return showNativeWindow();
}

async function waitForState(
  getState: () => Promise<NativeWindowState>,
  stateKey: "minimized" | "visible",
  expected: boolean,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<NativeWindowState> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const state = await getState();
      if (state[stateKey] === expected) return state;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  const detail = lastError instanceof Error ? ` Last reverse-RPC error: ${lastError.message}` : "";
  throw infrastructureInconclusive(
    `display preflight could not independently confirm ${stateKey}=${expected} through native reverse-RPC state.${detail}`,
  );
}

async function writeAtomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

/** Executes the display inducibility gate before any hidden-view scenario.
 * Commands are productive Tauri window controls; confirmation is only the
 * independent native reverse-RPC state. Failure is infrastructure-inconclusive
 * and no scenario may start from an assumed or merely textual window state. */
export async function executeHiddenViewDisplayInducibilityPreflight(input: {
  artifactRoot: string;
  deps?: DisplayPreflightDeps;
}): Promise<{ artifactPath: string; document: Record<string, unknown> }> {
  const deps = input.deps ?? {};
  const control = deps.control ?? productionControl;
  const getState = deps.getState ?? getNativeWindowState;
  const detect = deps.detectEnvironment ?? detectEnvironment;
  const environment = await detect();
  const timeoutMs = deps.timeoutMs ?? 3_000;
  const pollIntervalMs = deps.pollIntervalMs ?? 50;
  const operations: Record<string, unknown>[] = [];
  const sequence: Array<[WindowAction, "minimized" | "visible", boolean]> = [
    ["minimize", "minimized", true],
    ["restore", "minimized", false],
    ["hide", "visible", false],
    ["show", "visible", true],
  ];

  try {
    for (const [operation, stateKey, expected] of sequence) {
      const requestedAtUtc = new Date().toISOString();
      await control(operation);
      const observedState = await waitForState(
        getState,
        stateKey,
        expected,
        timeoutMs,
        pollIntervalMs,
      );
      operations.push({
        operation,
        independentObservable: "tauri_native_window_state_reverse_rpc",
        requestedAtUtc,
        confirmedAtUtc: new Date().toISOString(),
        observedState,
      });
    }
  } catch (error) {
    await Promise.allSettled([control("restore"), control("show")]);
    throw error;
  }

  const document = {
    schemaVersion: 1,
    kind: "rev003-hidden-view-display-inducibility-preflight",
    mechanism: "productive_tauri_window_controls_reverse_rpc",
    ...environment,
    measuredAtExecution: true,
    allRequiredTransitionsConfirmed: true,
    completedBeforeScenarioMatrix: true,
    textualAssertionOnly: false,
    simulatedOrAssumedWindowState: false,
    operations,
  };
  await writeAtomicJson(join(input.artifactRoot, hiddenViewDisplayPreflightArtifactPath), document);
  return { artifactPath: hiddenViewDisplayPreflightArtifactPath, document };
}
