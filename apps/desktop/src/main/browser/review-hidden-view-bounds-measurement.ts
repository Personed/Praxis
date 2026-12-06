import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import { infrastructureInconclusive } from "./review-hidden-control-error";

type Waiter = {
  tabId: string;
  resolve(bounds: BrowserBounds): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout;
};

const measuredByTab = new Map<string, BrowserBounds>();
const waiters = new Set<Waiter>();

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
  if (!validMeasuredBounds(bounds)) return;
  const measured = copy(bounds);
  measuredByTab.set(tabId, measured);
  for (const waiter of [...waiters]) {
    if (waiter.tabId !== tabId) continue;
    clearTimeout(waiter.timeout);
    waiters.delete(waiter);
    waiter.resolve(copy(measured));
  }
}

export function clearRendererMeasuredBrowserBounds(tabId: string): void {
  measuredByTab.delete(tabId);
}

export function getRendererMeasuredBrowserBounds(tabId: string): BrowserBounds | undefined {
  const measured = measuredByTab.get(tabId);
  return measured ? copy(measured) : undefined;
}

export async function waitForRendererMeasuredBrowserBounds(
  tabId: string,
  timeoutMs = 3_000,
): Promise<BrowserBounds> {
  const existing = getRendererMeasuredBrowserBounds(tabId);
  if (existing) return existing;
  return await new Promise<BrowserBounds>((resolve, reject) => {
    const timeout = setTimeout(() => {
      for (const waiter of [...waiters]) {
        if (waiter.timeout === timeout) waiters.delete(waiter);
      }
      reject(new Error("renderer browser-surface layout measurement timed out"));
    }, timeoutMs);
    waiters.add({ tabId, resolve, reject, timeout });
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
  waitForMeasuredBounds?(tabId: string, timeoutMs?: number): Promise<BrowserBounds>;
}): Promise<BrowserBounds> {
  const waitForMeasuredBounds = input.waitForMeasuredBounds ?? waitForRendererMeasuredBrowserBounds;
  const tab = input.createTab(input.window, {
    workspaceId: input.workspaceId,
    url: "about:blank#rev003-layout-measurement",
    select: true,
  });
  try {
    return await waitForMeasuredBounds(tab.id, input.timeoutMs ?? 3_000);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `initial browser-surface bounds are not factually measured after layout: ${detail}`,
    );
  } finally {
    try {
      input.closeTab(tab.id);
    } catch {
      // Measurement cleanup is best effort; absence of measurement already fails closed.
    }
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
  for (const waiter of [...waiters]) {
    clearTimeout(waiter.timeout);
    waiter.reject(new Error("measurement reset"));
  }
  waiters.clear();
}
