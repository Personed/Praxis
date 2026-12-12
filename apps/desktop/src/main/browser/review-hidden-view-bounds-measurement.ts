import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import { infrastructureInconclusive } from "./review-hidden-control-error";

type Waiter = {
  tabId: string;
  epoch: number;
  resolve(bounds: BrowserBounds): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout;
  // Window-level classification facts, set at record time and immune to the
  // evidence map's bounded eviction: once the measurement window is active,
  // a report for the target or for any other surface is recorded here
  // permanently, so timeout classification can never lose it to overflow —
  // no matter how many distinct surfaces report inside the window.
  targetReported: boolean;
  otherSurfaceReported: boolean;
};

const measuredByTab = new Map<string, BrowserBounds>();
const measurementWorkspaceByTab = new Map<string, string>();
const waiters = new Set<Waiter>();

type DiagnosticWindow = Pick<
  BrowserWindowType,
  "getBounds" | "isFocused" | "isMinimized" | "isVisible"
>;

function hiddenViewProbeDiagnosticsEnabled(): boolean {
  return process.env.MODUS_REV003_HIDDEN_VIEW_PROBE === "1";
}

function diagnosticNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function diagnosticBounds(value: unknown): {
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
} {
  const bounds = value && typeof value === "object" ? (value as Partial<BrowserBounds>) : {};
  return {
    x: diagnosticNumber(bounds.x),
    y: diagnosticNumber(bounds.y),
    width: diagnosticNumber(bounds.width),
    height: diagnosticNumber(bounds.height),
  };
}

function diagnosticWindowFacts(window: DiagnosticWindow | undefined): {
  visible: boolean | null;
  minimized: boolean | null;
  focused: boolean | null;
  bounds: ReturnType<typeof diagnosticBounds>;
} {
  const empty = {
    visible: null,
    minimized: null,
    focused: null,
    bounds: diagnosticBounds(undefined),
  };
  if (!window) return empty;
  try {
    return {
      visible: typeof window.isVisible === "function" ? window.isVisible() : null,
      minimized: typeof window.isMinimized === "function" ? window.isMinimized() : null,
      focused: typeof window.isFocused === "function" ? window.isFocused() : null,
      bounds: diagnosticBounds(
        typeof window.getBounds === "function" ? window.getBounds() : undefined,
      ),
    };
  } catch {
    return empty;
  }
}

function logRev003HiddenViewBoundsDiagnostic(input: {
  phase: string;
  channel?: string | null;
  tabId?: string | null;
  workspaceId?: string | null;
  outcome?: string | null;
  elapsedMs?: number | null;
  bounds?: unknown;
  window?: DiagnosticWindow;
}): void {
  if (!hiddenViewProbeDiagnosticsEnabled()) return;
  const windowFacts = diagnosticWindowFacts(input.window);
  console.log(
    `[rev003-bounds-diag] ${JSON.stringify({
      schemaVersion: 1,
      phase: input.phase,
      channel: input.channel ?? null,
      tabId: input.tabId ?? null,
      workspaceId: input.workspaceId ?? null,
      outcome: input.outcome ?? null,
      elapsedMs: diagnosticNumber(input.elapsedMs),
      bounds: diagnosticBounds(input.bounds),
      windowVisible: windowFacts.visible,
      windowMinimized: windowFacts.minimized,
      windowFocused: windowFacts.focused,
      windowBounds: windowFacts.bounds,
    })}`,
  );
}

// Per-measurement evidence: every measurement window increments the epoch and
// drops prior events, so timeout classification only ever uses fresh evidence
// captured inside the current window — never stale cross-measurement state.
// Hidden-view probe measurements are serial by design; concurrent windows are
// out of scope.
//
// Boundedness: one entry per reporting tab, keyed by tab id — classification
// only ever tests existence, so repeated reports for the same tab overwrite
// the single entry instead of accumulating. Entries are intentionally NOT
// dropped on tab close: a report received inside the active measurement
// window remains valid liveness evidence even if that surface then closes
// before the window times out, and dropping it would misclassify an alive
// renderer as silent. Boundedness instead comes from a hard entry cap with
// stale-epoch-first eviction plus the clear at every measurement start —
// production traffic outside a measurement window can never grow this state
// unboundedly no matter how often or how many distinct tabs report.
const MAX_RENDERER_REPORT_ENTRIES = 128;
const rendererReportEpochByTab = new Map<string, number>();
let measurementEpoch = 0;

// Measurement-window-level classification facts. Measurements are serial by
// design; the window registers its facts synchronously at measurement start —
// before any await — so even a report arriving during the window's own setup
// (before the waiter exists) is preserved, and unlike the bounded evidence
// map these two bits can never be evicted by overflow.
type MeasurementWindowFacts = {
  epoch: number;
  tabId: string;
  targetReported: boolean;
  otherSurfaceReported: boolean;
};
let activeMeasurementWindow: MeasurementWindowFacts | null = null;

function markActiveWaiters(tabId: string): void {
  if (activeMeasurementWindow !== null && activeMeasurementWindow.epoch === measurementEpoch) {
    if (activeMeasurementWindow.tabId === tabId) activeMeasurementWindow.targetReported = true;
    else activeMeasurementWindow.otherSurfaceReported = true;
  }
  for (const waiter of waiters) {
    if (waiter.epoch !== measurementEpoch) continue;
    if (waiter.tabId === tabId) waiter.targetReported = true;
    else waiter.otherSurfaceReported = true;
  }
}

function recordRendererReportEvidence(tabId: string): void {
  if (rendererReportEpochByTab.has(tabId)) {
    rendererReportEpochByTab.set(tabId, measurementEpoch);
    return;
  }
  if (rendererReportEpochByTab.size >= MAX_RENDERER_REPORT_ENTRIES) {
    // Evict useless entries first: evidence from an older epoch can never
    // satisfy the current window's classification. Insertion order then
    // bounds the worst case when everything belongs to the live epoch.
    for (const [evictTabId, evictEpoch] of rendererReportEpochByTab) {
      if (evictEpoch !== measurementEpoch) {
        rendererReportEpochByTab.delete(evictTabId);
        break;
      }
    }
    if (rendererReportEpochByTab.size >= MAX_RENDERER_REPORT_ENTRIES) {
      const oldest = rendererReportEpochByTab.keys().next();
      if (!oldest.done) rendererReportEpochByTab.delete(oldest.value);
    }
  }
  rendererReportEpochByTab.set(tabId, measurementEpoch);
}

/** Test-only introspection: number of per-tab report entries currently held,
 * so regressions can prove production traffic cannot accumulate state. */
export function rendererReportEvidenceSizeForTests(): number {
  return rendererReportEpochByTab.size;
}

function validMeasuredBounds(value: BrowserBounds): boolean {
  return (
    [value.x, value.y, value.width, value.height].every(
      (entry) => Number.isInteger(entry) && Number.isFinite(entry),
    ) &&
    value.width > 0 &&
    value.height > 0
  );
}

function copy(bounds: BrowserBounds): BrowserBounds {
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

/** Records the only bounds measurement trusted for hidden-view execution: the
 * renderer's post-layout measurement of the real browser surface, delivered
 * back through the trusted browser IPC channel. Direct main-process writes are
 * commands and are never measurement. */
export function recordRendererMeasuredBrowserBounds(tabId: string, bounds: BrowserBounds): void {
  const workspaceId = measurementWorkspaceByTab.get(tabId);
  // Epoch evidence is recorded unconditionally for every renderer report —
  // valid or invalid: any report is liveness evidence for the current
  // measurement window. Boundedness comes from single-entry-per-tab overwrite
  // plus epoch-window pruning at measurement start, never from filtering.
  recordRendererReportEvidence(tabId);
  markActiveWaiters(tabId);
  if (workspaceId !== undefined && hiddenViewProbeDiagnosticsEnabled()) {
    logRev003HiddenViewBoundsDiagnostic({
      phase: "measurement-renderer-report",
      tabId,
      workspaceId,
      outcome: "renderer_ipc_arrived",
      bounds,
    });
  }
  if (!validMeasuredBounds(bounds)) {
    if (workspaceId !== undefined) {
      logRev003HiddenViewBoundsDiagnostic({
        phase: "measurement-rejected",
        tabId,
        workspaceId,
        outcome: "invalid_bounds",
        bounds,
      });
    }
    return;
  }
  const measured = copy(bounds);
  measuredByTab.set(tabId, measured);
  if (workspaceId !== undefined) {
    logRev003HiddenViewBoundsDiagnostic({
      phase: "measurement-recorded",
      tabId,
      workspaceId,
      outcome: "recorded",
      bounds: measured,
    });
  }
  for (const waiter of [...waiters]) {
    if (waiter.tabId !== tabId) continue;
    clearTimeout(waiter.timeout);
    waiters.delete(waiter);
    waiter.resolve(copy(measured));
  }
}

export function clearRendererMeasuredBrowserBounds(tabId: string): void {
  // Only the measured-bounds cache is tab-lifecycle state: once the tab is
  // gone its bounds are meaningless. Report evidence is deliberately retained
  // across close — inside an active measurement window it is still valid
  // liveness proof for timeout classification, and boundedness is enforced by
  // the hard cap and the epoch clear, not by tab lifetime.
  measuredByTab.delete(tabId);
}

export function getRendererMeasuredBrowserBounds(tabId: string): BrowserBounds | undefined {
  const measured = measuredByTab.get(tabId);
  return measured ? copy(measured) : undefined;
}

export async function waitForRendererMeasuredBrowserBounds(
  tabId: string,
  timeoutMs = 3_000,
  epoch = measurementEpoch,
): Promise<BrowserBounds> {
  const existing = getRendererMeasuredBrowserBounds(tabId);
  if (existing) return existing;
  return await new Promise<BrowserBounds>((resolve, reject) => {
    let waiterFlags: { targetReported: boolean; otherSurfaceReported: boolean } | undefined;
    const timeout = setTimeout(() => {
      for (const waiter of [...waiters]) {
        if (waiter.timeout === timeout) waiters.delete(waiter);
      }
      // Classification facts come primarily from the waiter-level flags —
      // set at record time and immune to bounded eviction — with the bounded
      // map scan covering reports that arrived before this waiter registered.
      let tabReported = waiterFlags?.targetReported ?? false;
      let otherSurfaceReported = waiterFlags?.otherSurfaceReported ?? false;
      if (activeMeasurementWindow !== null && activeMeasurementWindow.epoch === epoch) {
        if (activeMeasurementWindow.tabId === tabId && activeMeasurementWindow.targetReported) {
          tabReported = true;
        }
        if (activeMeasurementWindow.otherSurfaceReported) otherSurfaceReported = true;
      }
      for (const [reportTabId, reportEpoch] of rendererReportEpochByTab) {
        if (reportEpoch !== epoch) continue;
        if (reportTabId === tabId) tabReported = true;
        else otherSurfaceReported = true;
      }
      // Instrumented three-way distinction: a renderer silent everywhere
      // points at the render pipeline never producing layout (e.g.
      // compositing never frames under a headless display); a renderer that
      // reported only for other surfaces is alive, so the failure is scoped
      // to this measurement surface; a renderer that reported for this tab
      // only with invalid bounds points at the surface existing but not
      // being measurable.
      const detail = tabReported
        ? "renderer browser-surface layout measurement timed out (renderer responded for this surface only with invalid or unmatched reports)"
        : otherSurfaceReported
          ? "renderer browser-surface layout measurement timed out (renderer emitted measurement reports for other surfaces but never for this measurement surface)"
          : "renderer browser-surface layout measurement timed out (renderer never emitted any measurement report within this measurement window)";
      reject(new Error(detail));
    }, timeoutMs);
    const waiter: Waiter = {
      tabId,
      epoch,
      resolve,
      reject,
      timeout,
      targetReported: false,
      otherSurfaceReported: false,
    };
    waiterFlags = waiter;
    waiters.add(waiter);
  });
}

/** Measures the browser surface after real renderer layout by creating a
 * measurement-only tab, waiting for the renderer's trusted bounds report and
 * closing the tab. It performs no user workload and fails closed when the
 * browser surface is not actually open/measurable. */
export async function measureHiddenViewBrowserSurfaceBounds(input: {
  window: BrowserWindowType;
  workspaceId: string;
  timeoutMs?: number;
  createTab(
    window: BrowserWindowType | undefined,
    input: { workspaceId: string; url?: string; select?: boolean },
  ): { id: string };
  closeTab(tabId: string): void;
  waitForMeasuredBounds?(tabId: string, timeoutMs?: number, epoch?: number): Promise<BrowserBounds>;
  onMeasurementTabCreated?(tabId: string): void | Promise<void>;
}): Promise<BrowserBounds> {
  const waitForMeasuredBounds = input.waitForMeasuredBounds ?? waitForRendererMeasuredBrowserBounds;
  const startedAt = hiddenViewProbeDiagnosticsEnabled() ? Date.now() : 0;
  logRev003HiddenViewBoundsDiagnostic({
    phase: "measurement-start",
    workspaceId: input.workspaceId,
    outcome: "started",
    window: input.window,
  });
  const tab = input.createTab(input.window, {
    workspaceId: input.workspaceId,
    url: "about:blank#rev003-layout-measurement",
    select: true,
  });
  measurementEpoch += 1;
  const epoch = measurementEpoch;
  rendererReportEpochByTab.clear();
  activeMeasurementWindow = {
    epoch,
    tabId: tab.id,
    targetReported: false,
    otherSurfaceReported: false,
  };
  measurementWorkspaceByTab.set(tab.id, input.workspaceId);
  logRev003HiddenViewBoundsDiagnostic({
    phase: "measurement-tab-created",
    tabId: tab.id,
    workspaceId: input.workspaceId,
    outcome: "created",
    window: input.window,
  });
  try {
    await input.onMeasurementTabCreated?.(tab.id);
    const measured = await waitForMeasuredBounds(tab.id, input.timeoutMs ?? 3_000, epoch);
    logRev003HiddenViewBoundsDiagnostic({
      phase: "measurement-wait-finished",
      tabId: tab.id,
      workspaceId: input.workspaceId,
      outcome: "measured",
      elapsedMs: Date.now() - startedAt,
      bounds: measured,
      window: input.window,
    });
    return measured;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logRev003HiddenViewBoundsDiagnostic({
      phase: "measurement-wait-finished",
      channel: detail,
      tabId: tab.id,
      workspaceId: input.workspaceId,
      outcome: detail.includes("timed out") ? "timeout" : "wait_error",
      elapsedMs: Date.now() - startedAt,
      window: input.window,
    });
    throw infrastructureInconclusive(
      `initial browser-surface bounds are not factually measured after layout: ${detail}`,
    );
  } finally {
    if (activeMeasurementWindow?.epoch === epoch) activeMeasurementWindow = null;
    measurementWorkspaceByTab.delete(tab.id);
    try {
      input.closeTab(tab.id);
    } catch {
      // Measurement cleanup is best effort; absence of measurement already fails closed.
    }
  }
}

/**
 * Waits for the target surface's measured bounds inside a freshly opened
 * measurement epoch: the epoch increments and prior report evidence is dropped
 * synchronously at the start — before any await — so timeout classification
 * only ever uses evidence captured inside this window, never reports from
 * earlier measurement epochs. Reports for the target recorded inside the
 * window satisfy the wait even when they arrive before the waiter registration
 * (through the measured-bounds cache and the eviction-proof window facts);
 * reports for other surfaces inside the window still classify distinctly.
 * Measurements are serial by design, matching `measureHiddenViewBrowserSurfaceBounds`.
 */
export async function waitForMeasuredBrowserBoundsInFreshEpoch(
  tabId: string,
  timeoutMs = 3_000,
): Promise<BrowserBounds> {
  measurementEpoch += 1;
  const epoch = measurementEpoch;
  rendererReportEpochByTab.clear();
  activeMeasurementWindow = {
    epoch,
    tabId,
    targetReported: false,
    otherSurfaceReported: false,
  };
  try {
    return await waitForRendererMeasuredBrowserBounds(tabId, timeoutMs, epoch);
  } finally {
    if (activeMeasurementWindow?.epoch === epoch) activeMeasurementWindow = null;
  }
}

export function sameMeasuredBrowserBounds(left: BrowserBounds, right: BrowserBounds): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function resetRendererMeasuredBrowserBoundsForTests(): void {
  measuredByTab.clear();
  measurementWorkspaceByTab.clear();
  rendererReportEpochByTab.clear();
  measurementEpoch = 0;
  activeMeasurementWindow = null;
  for (const waiter of [...waiters]) {
    clearTimeout(waiter.timeout);
    waiter.reject(new Error("measurement reset"));
  }
  waiters.clear();
}
