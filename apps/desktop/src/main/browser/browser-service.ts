import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow as BrowserWindowType, shell } from "electron";
import type { BrowserBounds, BrowserTabInfo } from "../../shared/contracts";
import type { RedactedCdpEvent } from "./cdp/events";
import { loadUrlBounded } from "./cdp/lifecycle";
import { captureScreenshot } from "./cdp/screenshot";
import { captureSnapshot } from "./cdp/snapshot";
import type { DesignThemeTokens } from "./design-overlay";
import { captureDirectory, reviewRunCaptureRegistry } from "./review-capture-owner";
import { clearRendererMeasuredBrowserBounds } from "./review-hidden-view-bounds-measurement";
import { normalizeBrowserUrl } from "./security";
import {
  closeTab,
  createTab,
  emitBrowserEvent,
  getTab,
  listTabs,
  resolveTab,
  selectTab,
  type TabTarget,
  tabsForWorkspace,
  updateTabInfo,
  workspaceActiveTab,
} from "./tab-store";
import { hideView, setViewBounds, showView } from "./view-host";

/**
 * Public facade for the in-app browser. Composes the focused modules
 * (tab-store / view-host / security / cdp/*) behind the stable API consumed by
 * the IPC layer, the agent tool layer, and the context service.
 */

export type { TabTarget as BrowserOpTarget };
export { normalizeBrowserUrl };

const SCREENSHOT_DIR = "browser-screenshots";

/* ── Tab management (IPC layer) ───────────────────────────────────────── */

export function listBrowserTabs(workspaceId?: string): BrowserTabInfo[] {
  return listTabs(workspaceId);
}

export function getActiveBrowserTab(workspaceId: string): BrowserTabInfo | undefined {
  const tab = workspaceActiveTab(workspaceId);
  return tab ? updateTabInfo(tab) : undefined;
}

/** Live-tab check for validating renderer-reported surface evidence: reports
 * for closed or never-existent tab ids must never be recorded, otherwise
 * arbitrary renderer-controlled ids could recreate or pollute measurement
 * evidence after cleanup. */
export function hasBrowserTab(tabId: string): boolean {
  return getTab(tabId) !== undefined;
}

export function createBrowserTab(
  window: BrowserWindowType | undefined,
  input: { workspaceId: string; url?: string; select?: boolean },
): BrowserTabInfo {
  return createTab(window, input);
}

export function selectBrowserTab(
  window: BrowserWindowType | undefined,
  tabId: string,
  workspaceId?: string,
): BrowserTabInfo {
  if (workspaceId !== undefined) {
    resolveTab({ tabId, workspaceId });
  }
  return selectTab(window, tabId);
}

export function closeBrowserTab(tabId: string, workspaceId?: string): void {
  clearRendererMeasuredBrowserBounds(tabId);
  if (workspaceId !== undefined) {
    resolveTab({ tabId, workspaceId });
  }
  closeTab(tabId);
}

export async function navigateBrowser(input: {
  window?: BrowserWindowType;
  workspaceId?: string;
  tabId?: string;
  url: string;
  newTab?: boolean;
  /** True for agent-tool navigations: lights the "AI in control" glow. */
  agentInitiated?: boolean;
  /** Owning agent session for agent-initiated navigation. */
  agentSessionId?: string;
}): Promise<BrowserTabInfo> {
  const agentSessionId = input.agentInitiated ? input.agentSessionId : undefined;
  if (input.agentInitiated && !agentSessionId) {
    throw new Error("agentSessionId is required for agent-initiated browser navigation.");
  }
  const url = normalizeBrowserUrl(input.url);
  const shouldCreateTab = input.newTab || !input.tabId;
  let info: BrowserTabInfo;
  if (shouldCreateTab) {
    const sourceTab = input.tabId
      ? resolveTab({
          tabId: input.tabId,
          ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        })
      : undefined;
    const workspaceId = input.workspaceId ?? sourceTab?.workspaceId;
    if (!workspaceId) {
      throw new Error("workspaceId is required to create a browser tab.");
    }
    info = createTab(input.window, { workspaceId, select: true });
  } else {
    const tabId = input.tabId;
    if (!tabId) {
      throw new Error("tabId is required to navigate an existing browser tab.");
    }
    resolveTab({
      tabId,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    });
    info = selectTab(input.window, tabId);
  }
  const tab = resolveTab({ tabId: info.id });
  if (agentSessionId) {
    // Agent navigations hold the same session-scoped visual lease as tools.
    engageAgentBrowser({ tabId: info.id }, agentSessionId);
  }
  // Bounded so a page that never fires did-finish-load can't hang the agent;
  // ERR_ABORTED (follow-up nav / redirect / our stop) is handled inside.
  await loadUrlBounded(tab.view.webContents, url);
  return updateTabInfo(tab);
}

export function navigateBrowserBack(target: TabTarget = {}): BrowserTabInfo {
  const tab = resolveTab(target);
  if (tab.view.webContents.navigationHistory.canGoBack()) {
    tab.view.webContents.navigationHistory.goBack();
  }
  return updateTabInfo(tab);
}

export function navigateBrowserForward(target: TabTarget = {}): BrowserTabInfo {
  const tab = resolveTab(target);
  if (tab.view.webContents.navigationHistory.canGoForward()) {
    tab.view.webContents.navigationHistory.goForward();
  }
  return updateTabInfo(tab);
}

export function reloadBrowser(target: TabTarget = {}): BrowserTabInfo {
  const tab = resolveTab(target);
  tab.view.webContents.reload();
  return updateTabInfo(tab);
}

export function showBrowserTab(
  window: BrowserWindowType,
  tabId: string,
  bounds: BrowserBounds,
  input: { overlayRemoved?: boolean } = {},
): void {
  const tab = resolveTab({ tabId });
  showView(tab, window, bounds);
  reviewRunCaptureRegistry.recordTabTransition(
    tabId,
    input.overlayRemoved ? "overlay_removed" : "view_shown",
    undefined,
    "visible",
  );
  updateTabInfo(tab);
}

export function setBrowserBounds(tabId: string, bounds: BrowserBounds): void {
  const tab = resolveTab({ tabId });
  setViewBounds(tab, bounds);
}

export function hideBrowserTab(
  tabId: string,
  input: { hiddenState?: "native_set_visible_false" | "panel_suppressed_by_overlay" } = {},
): void {
  const tab = getTab(tabId);
  if (tab) {
    hideView(tab);
    const hiddenState = input.hiddenState ?? "native_set_visible_false";
    reviewRunCaptureRegistry.recordTabTransition(tabId, hiddenState, hiddenState, "hidden");
  }
}

/**
 * Input forwarded from the renderer (Tauri mode: DOM events on the screencast
 * canvas). Remote WebContentsViews implement dispatchInput → CDP Input domain;
 * native Electron views render their own surface and ignore this.
 */

/** Sets the REV-003 hidden-view fixture's factual visual marker inside the
 * real browser target. Probe orchestration uses this before checkpoints; it is
 * not a visibility claim and fails closed when the fixture control is absent. */
/**
 * Mutates the hidden-view fixture marker and resolves only after factual paint:
 * the evaluated script chains a double requestAnimationFrame after the DOM
 * mutation, so resolution is impossible before the renderer actually produced
 * a frame containing the mutation — `executeJavaScript` returning the value
 * alone would not prove the canvas/DOM ever painted. Bounded so a surface that
 * never paints rejects instead of hanging the checkpoint frontier.
 */
export async function setHiddenViewFrameMarker(
  tabId: string,
  frameMarker: number,
  timeoutMs = 3_000,
): Promise<void> {
  if (!Number.isInteger(frameMarker) || frameMarker < 0 || frameMarker > 0xffffffff) {
    throw new Error("frameMarker must be a uint32");
  }
  const tab = resolveTab({ tabId });
  let timeout: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      tab.view.webContents.executeJavaScript(
        `(async () => {
          const applied = globalThis.setHiddenViewFrameMarker?.(${frameMarker});
          if (applied !== ${frameMarker}) return applied;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          return applied;
        })()`,
      ),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`frame marker paint was not observed within ${timeoutMs}ms`));
        }, timeoutMs);
        timeout.unref?.();
      }),
    ]);
    if (result !== frameMarker) {
      throw new Error("hidden-view fixture did not confirm the requested frame marker");
    }
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/**
 * Read-only probe of the hidden-view fixture document: factual readiness
 * evidence for the marker control barrier. Never executes the mutating
 * control — it only reads directly observable document facts. Facts that are
 * unavailable are reported as such rather than fabricated.
 */
export async function probeHiddenViewFixtureDocument(
  tabId: string,
  timeoutMs = 3_000,
): Promise<Record<string, unknown>> {
  const tab = resolveTab({ tabId });
  let timeout: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      tab.view.webContents.executeJavaScript(
        `(() => {
          const getter = globalThis.hiddenViewMarkerFrameMarker;
          const resources = [];
          try {
            for (const entry of performance.getEntriesByType("resource")) {
              if (
                typeof entry.name === "string" &&
                (entry.name.includes("marker-renderer") || entry.name.endsWith("index.html"))
              ) {
                resources.push(entry.name);
              }
            }
          } catch {
            // resource timing unavailable — omitted factually below
          }
          let markerValue = null;
          if (typeof getter === "function") {
            try {
              markerValue = getter();
            } catch {
              markerValue = null;
            }
          }
          return {
            href: String(location.href),
            readyState: document.readyState,
            title: document.title,
            markerControlType: typeof globalThis.setHiddenViewFrameMarker,
            markerGetterType: typeof getter,
            canvasCount: document.querySelectorAll("canvas").length,
            scriptCount: document.querySelectorAll("script").length,
            markerValue,
            markerResources: resources,
          };
        })()`,
      ),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`fixture document probe did not settle within ${timeoutMs}ms`));
        }, timeoutMs);
        timeout.unref?.();
      }),
    ]);
    if (typeof result !== "object" || result === null) {
      throw new Error("fixture document probe returned no factual document facts");
    }
    return result as Record<string, unknown>;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function dispatchBrowserInput(
  tabId: string,
  event: Record<string, unknown>,
): Promise<void> {
  const tab = getTab(tabId);
  const remote = tab?.view as unknown as
    | { dispatchInput?: (event: Record<string, unknown>) => Promise<void> }
    | undefined;
  await remote?.dispatchInput?.(event);
}

export function toggleBrowserDevtools(tabId: string): BrowserTabInfo {
  const tab = resolveTab({ tabId });
  if (tab.view.webContents.isDevToolsOpened()) {
    tab.view.webContents.closeDevTools();
  } else {
    tab.view.webContents.openDevTools({ mode: "right" });
  }
  return updateTabInfo(tab);
}

export async function openBrowserExternal(tabId: string): Promise<void> {
  const tab = resolveTab({ tabId });
  const url = tab.view.webContents.getURL();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Only http(s) browser pages can be opened externally.");
  }
  await shell.openExternal(url);
}

/** Explicit CDP-readiness barrier: resolves when the tab's debugger attach and
 * domain enablement are complete, or rejects with a classified timeout. Capture
 * pipelines that fail permanently on the first frame error must await this
 * barrier before starting instead of racing the fire-and-forget attach. */
export async function waitForBrowserTabCdpReady(tabId: string, timeoutMs = 3_000): Promise<void> {
  const tab = resolveTab({ tabId });
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      tab.cdp.ensureAttached(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`cdp attach readiness timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Non-user-workload measurement surface URL: BrowserPanel correctly does not
 * mount a viewport for pure about:blank (product visual design), so the probe
 * measurement surface uses this hash URL to ever produce renderer layout. */
export const REVIEW_MEASUREMENT_SURFACE_URL = "about:blank#rev003-browser-surface-measurement";

/**
 * Factual first-load/paint settle barrier for a freshly created tab whose URL
 * load is fire-and-forget: CDP readiness alone does not prove the document
 * committed or that the renderer ever produced a frame. Resolves only when
 * (1) the debugger attach is ready, (2) the pending load finished and the
 * committed URL is still the expected one — a raced or aborted first load
 * leaves a different/empty commit and fails closed — and (3) the renderer
 * produced at least one animation frame after load, which is factual paint
 * pipeline evidence. Rejects with a classified error otherwise; callers treat
 * any failure as infrastructure-inconclusive.
 */
export async function waitForBrowserTabFirstLoadPaint(
  tabId: string,
  input: { expectedUrl?: string; timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = input.timeoutMs ?? 3_000;
  await waitForBrowserTabCdpReady(tabId, timeoutMs);
  const tab = resolveTab({ tabId });
  const webContents = tab.view.webContents;
  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(1, deadline - Date.now());

  if (webContents.isLoading()) {
    await new Promise<void>((resolve, reject) => {
      let timeout: NodeJS.Timeout | undefined;
      const cleanup = (): void => {
        if (timeout) clearTimeout(timeout);
        webContents.removeListener("did-finish-load", onFinish);
        webContents.removeListener("did-fail-load", onFail);
      };
      const onFinish = (): void => {
        cleanup();
        resolve();
      };
      const onFail = (_event: unknown, errorCode: number, errorDescription: string): void => {
        cleanup();
        reject(new Error(`first load failed before capture (${errorCode}: ${errorDescription})`));
      };
      webContents.once("did-finish-load", onFinish);
      webContents.on("did-fail-load", onFail);
      timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`first load did not finish within ${remaining()}ms`));
      }, remaining());
      timeout.unref?.();
    });
  }
  const committedUrl = webContents.getURL();
  if (input.expectedUrl !== undefined && committedUrl !== input.expectedUrl) {
    throw new Error(
      `first load did not commit the expected measurement document: committed ${JSON.stringify(committedUrl) || "nothing"} instead of ${JSON.stringify(input.expectedUrl)}`,
    );
  }
  if (committedUrl === "") {
    throw new Error("first load never committed any document before capture");
  }

  // Factual paint evidence: a requestAnimationFrame pair only fires when the
  // renderer actually produces frames for this surface; a hidden/never-
  // composited surface never resolves it.
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      webContents.executeJavaScript(
        "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
      ),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`first paint was not observed within ${remaining()}ms`));
        }, remaining());
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/**
 * Starts owner-separated continuous capture for a review execution. The
 * explicit reviewRunId/captureSessionId are the ownership identity; browser
 * visibility is only instrumentation input and never owns the capture.
 */
export function startReviewRunBrowserCapture(input: {
  tabId: string;
  reviewRunId: string;
  captureSessionId: string;
  conversationId: string;
  captureRoot: string;
}): void {
  const tab = resolveTab({ tabId: input.tabId });
  reviewRunCaptureRegistry.start({
    reviewRunId: input.reviewRunId,
    captureSessionId: input.captureSessionId,
    tabId: input.tabId,
    conversationId: input.conversationId,
    directory: captureDirectory(input.captureRoot, input.reviewRunId, input.captureSessionId),
    frameSource: {
      captureFrame: async () => {
        const image = await tab.view.webContents.capturePage(undefined, { stayHidden: true });
        return image.toPNG();
      },
    },
  });
}

/** Closes every browser surface of a workspace as part of the productive
 * workspace-removal path. Captures are settled with the workspace trigger
 * before the hosting tabs receive their ordinary close trigger. */
export async function closeBrowserWorkspace(workspaceId: string): Promise<void> {
  const workspaceTabs = tabsForWorkspace(workspaceId);
  await Promise.all(
    workspaceTabs.map((tab) => reviewRunCaptureRegistry.stopForTab(tab.info.id, "close_workspace")),
  );
  for (const tab of workspaceTabs) {
    closeBrowserTab(tab.info.id, workspaceId);
  }
}

/** Force-removes the renderer/container behind a tab without the orderly tab
 * close path. Negative-control infrastructure uses this only to measure the
 * mandatory fail-closed container-removal stop. */
export function forceRemoveBrowserTabContainer(tabId: string): void {
  const tab = resolveTab({ tabId });
  const webContents = tab.view.webContents as typeof tab.view.webContents & {
    forcefullyCrashRenderer?: () => void;
    destroy?: () => void;
  };
  if (webContents.forcefullyCrashRenderer) {
    webContents.forcefullyCrashRenderer();
    return;
  }
  if (!webContents.destroy) throw new Error("browser container cannot be force-removed factually");
  webContents.destroy();
}

export async function completeReviewRunBrowserCapture(reviewRunId: string): Promise<void> {
  await reviewRunCaptureRegistry.stopForRun(reviewRunId, "complete_review_run");
}

export async function cancelReviewRunBrowserCapture(reviewRunId: string): Promise<void> {
  await reviewRunCaptureRegistry.stopForRun(reviewRunId, "cancel_review_run");
}

/* ── Find in page (UI find bar) ───────────────────────────────────────── */

export function findInBrowserPage(
  tabId: string,
  query: string,
  options: { forward?: boolean; findNext?: boolean; matchCase?: boolean } = {},
): void {
  const tab = resolveTab({ tabId });
  tab.view.webContents.findInPage(query, {
    forward: options.forward ?? true,
    findNext: options.findNext ?? false,
    matchCase: options.matchCase ?? false,
  });
}

export function stopFindInBrowserPage(
  tabId: string,
  action: "clearSelection" | "keepSelection" | "activateSelection" = "clearSelection",
): void {
  const tab = getTab(tabId);
  tab?.view.webContents.stopFindInPage(action);
}

/* ── Agent operations (CDP-backed) ────────────────────────────────────── */

/**
 * Drop the "AI in control" visuals (glow + cursor) for every tab of a
 * workspace. Called by the agent runtime when a run finishes, fails, or is
 * cancelled — the visual control session spans the whole run, not one tool.
 */
export function releaseAgentBrowserControl(workspaceId: string, sessionId: string): void {
  for (const tab of tabsForWorkspace(workspaceId)) {
    if (tab.agentControlOwners.delete(sessionId) && tab.agentControlOwners.size === 0) {
      void tab.visual.release();
    }
  }
}

/**
 * Light the "AI in control" visuals (breathing glow + cursor) for the tab a
 * browser tool is about to act on. Called for EVERY agent browser tool — read-
 * only ones (snapshot, screenshot, console…) included — so the presence shows
 * the moment the agent touches the browser and stays until the run releases it.
 * Best-effort: no tab yet (e.g. browser_tabs list before any tab) → no-op.
 */
export function engageAgentBrowser(target: TabTarget = {}, sessionId: string): void {
  try {
    const tab = resolveTab(target);
    if (!tab.agentControlOwners.has(sessionId)) {
      tab.agentControlOwners.add(sessionId);
      void tab.visual.engage();
    }
    emitBrowserEvent({
      type: "browser.agent-activity",
      workspaceId: tab.workspaceId,
      tabId: tab.info.id,
    });
  } catch {
    // No resolvable tab yet — nothing to light up.
  }
}

/**
 * Toggle the user-driven Design Mode overlay for a tab (point-and-select →
 * chat context). `theme` carries Modus's resolved light/dark tokens so the
 * in-page overlay matches the app's own look regardless of the page.
 */
export async function setBrowserDesignMode(
  tabId: string,
  enabled: boolean,
  theme?: DesignThemeTokens,
): Promise<BrowserTabInfo> {
  const tab = resolveTab({ tabId });
  await tab.design.setEnabled(enabled, theme);
  emitBrowserEvent({
    type: "browser.design-mode-changed",
    workspaceId: tab.workspaceId,
    tabId,
    enabled,
  });
  return updateTabInfo(tab);
}

export async function sendBrowserCdp(
  target: TabTarget,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
  signal?: AbortSignal,
  agentSessionId?: string,
): Promise<unknown> {
  const tab = resolveTab(target);
  await tab.cdp.ensureAttached();
  return tab.cdp.sendAgent(
    method,
    params,
    sessionId,
    {
      tabId: tab.info.id,
      toolName: "browser_cdp",
      ...(agentSessionId ? { agentSessionId } : {}),
    },
    signal,
  );
}

export function drainBrowserEvents(target: TabTarget = {}): RedactedCdpEvent[] {
  return resolveTab(target).cdp.drainEvents();
}

export async function takeBrowserScreenshot(input: {
  target?: TabTarget;
  fullPage?: boolean;
}): Promise<{
  path: string;
  width: number;
  height: number;
  imageWidth?: number;
  imageHeight?: number;
  deviceScaleFactor?: number;
  base64: string;
}> {
  const tab = resolveTab(input.target ?? {});
  // The AI cursor must never appear in what the model sees as "the page".
  const shot = await tab.visual.hideDuring(() =>
    captureScreenshot(tab.cdp, { fullPage: input.fullPage === true }),
  );
  const dir = join(app.getPath("userData"), SCREENSHOT_DIR);
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${tab.info.id}-${Date.now()}.png`);
  writeFileSync(filePath, Buffer.from(shot.base64, "base64"));
  return {
    path: filePath,
    width: shot.width,
    height: shot.height,
    ...(shot.imageWidth !== undefined ? { imageWidth: shot.imageWidth } : {}),
    ...(shot.imageHeight !== undefined ? { imageHeight: shot.imageHeight } : {}),
    ...(shot.deviceScaleFactor !== undefined ? { deviceScaleFactor: shot.deviceScaleFactor } : {}),
    base64: shot.base64,
  };
}

export async function takeBrowserSnapshot(input: {
  target?: TabTarget;
  maxLines?: number;
  maxDepth?: number;
}): Promise<{
  text: string;
  refCount: number;
  truncated: boolean;
}> {
  const tab = resolveTab(input.target ?? {});
  const page = {
    url: tab.view.webContents.getURL(),
    title: tab.view.webContents.getTitle(),
  };
  return captureSnapshot(tab.cdp, tab.snapshots, page, {
    ...(input.maxLines !== undefined ? { maxLines: input.maxLines } : {}),
    ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
  });
}

export async function resizeBrowser(
  target: TabTarget,
  width: number,
  height: number,
): Promise<BrowserTabInfo> {
  const tab = resolveTab(target);
  // Viewport emulation (the Puppeteer/Playwright setViewport mechanism), never
  // setBounds: the native view's geometry belongs to the renderer layout.
  await tab.cdp.ensureAttached();
  await tab.cdp.sendInternal("Emulation.setDeviceMetricsOverride", {
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    deviceScaleFactor: 0,
    mobile: false,
  });
  return updateTabInfo(tab);
}

export function setBrowserLock(target: TabTarget, locked: boolean): BrowserTabInfo {
  const tab = resolveTab(target);
  tab.info = { ...tab.info, locked, updatedAt: new Date().toISOString() };
  emitBrowserEvent({ type: "browser.updated", tab: tab.info });
  return tab.info;
}

/* ── Agent context feed ───────────────────────────────────────────────── */

export function activeBrowserContext(workspaceId: string): string | undefined {
  const tab = workspaceActiveTab(workspaceId);
  if (!tab) {
    return undefined;
  }
  const info = updateTabInfo(tab);
  const consoleSummary = tab.consoleMessages
    .slice(-10)
    .map((entry) => `${entry.level}: ${entry.text}`)
    .join("\n");
  const networkSummary = tab.network
    .list({ failedOnly: true, limit: 20 })
    .map((entry) => `${entry.status ?? "failed"} ${entry.method} ${entry.url}`)
    .join("\n");
  return [
    `Browser tab: ${info.title}`,
    `URL: ${info.url}`,
    consoleSummary ? `Console\n${consoleSummary}` : "",
    networkSummary ? `Network issues\n${networkSummary}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
