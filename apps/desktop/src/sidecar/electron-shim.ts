/**
 * Electron API shim for the Node sidecar (Tauri migration).
 * Implements the subset of `electron` that src/main uses, on plain Node.
 * Window/webContents send() broadcasts events over the sidecar RPC.
 */

import {
  type ChildProcess,
  execFile,
  execFileSync,
  type Serializable,
  spawn,
  spawnSync,
} from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname, release as osRelease, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

// ---- broadcast hook: rpc.ts registers the socket broadcast via bus.ts ----
import { broadcastEvent } from "./bus";
import { darkFromDarwinAppleInterfaceProbe } from "./native-theme-probe";
import {
  createInMemoryKeychainBackend,
  createReverseKeychainBackend,
  probeKeychainAvailability,
  resolveStorageKeyHex,
} from "./storage-key";

export { setEventBroadcaster as __setEventBroadcaster } from "./bus";

// ---- app ----
const dataRoot = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "modus");
mkdirSync(dataRoot, { recursive: true });

// Packaged runs get MODUS_RESOURCES_PATH from the shell; main code resolves
// bundled binaries via process.resourcesPath like it did under Electron.
if (process.env.MODUS_RESOURCES_PATH) {
  (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath =
    process.env.MODUS_RESOURCES_PATH;
}
if (!process.resourcesPath) {
  (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath = join(
    process.execPath,
    "..",
    "..",
    "resources",
  );
}
// Electron exposes process.getSystemVersion(); keep parity for callers that
// log the OS release (sidecar boot, main window diagnostics).
if (typeof process.getSystemVersion !== "function") {
  (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion = () =>
    osRelease();
}

class AppShim extends EventEmitter {
  private readyResolve!: () => void;
  private readonly ready = new Promise<void>((r) => (this.readyResolve = r));

  constructor() {
    super();
    queueMicrotask(() => this.readyResolve());
  }
  whenReady(): Promise<void> {
    return this.ready;
  }
  isReady(): boolean {
    return true;
  }
  quit(): void {
    process.exit(0);
  }
  exit(code = 0): void {
    process.exit(code);
  }
  getPath(name: string): string {
    switch (name) {
      case "userData":
        return dataRoot;
      case "home":
        return homedir();
      case "temp":
        return tmpdir();
      case "appData":
        return join(homedir(), ".config");
      case "documents":
        return join(homedir(), "Documents");
      case "downloads":
        return join(homedir(), "Downloads");
      case "desktop":
        return join(homedir(), "Desktop");
      case "logs":
        return join(dataRoot, "logs");
      default:
        return join(dataRoot, name);
    }
  }
  setPath(_name: string, _path: string): void {}
  getVersion(): string {
    try {
      const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
      return pkg.version ?? "0.0.0";
    } catch {
      return "0.0.0";
    }
  }
  getName(): string {
    return "Praxis";
  }
  get name(): string {
    return "Praxis";
  }
  setName(_name: string): void {}
  setAboutPanelOptions(_o: unknown): void {}
  getAppPath(): string {
    return process.cwd();
  }
  isPackaged = Boolean(process.env.MODUS_RESOURCES_PATH);
  getLocale(): string {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  }
  getPreferredSystemLanguages(): string[] {
    return [this.getLocale()];
  }
  getSystemLocale(): string {
    return this.getLocale();
  }
  requestSingleInstanceLock(): boolean {
    return true;
  }
  releaseSingleInstanceLock(): void {}
  hasSingleInstanceLock(): boolean {
    return true;
  }
  setAppUserModelId(_id: string): void {}
  setActivationPolicy(_p: string): void {}
  dock = { hide() {}, show() {}, setMenu() {}, setIcon() {} };
  commandLine = {
    appendSwitch(_s: string, _v?: string) {},
    appendArgument(_v: string) {},
    hasSwitch() {
      return false;
    },
    getSwitchValue() {
      return "";
    },
  };
  getAppMetrics() {
    return [];
  }
  getGPUFeatureStatus() {
    return {};
  }
  isAccessibilitySupportEnabled() {
    return false;
  }
  setAccessibilitySupportEnabled(_e: boolean) {}
  override on = super.on.bind(this);
  override once = super.once.bind(this);
}
export const app = new AppShim();
export type App = AppShim;

declare global {
  // Electron augments process at runtime; the shim keeps the same surface.
  namespace NodeJS {
    interface Process {
      resourcesPath: string;
      getSystemVersion(): string;
    }
  }
}

// ---- Debugger (declared before WebContents so field init sees it) ----
export class Debugger extends EventEmitter {
  attach(_version?: string): void {}
  detach(): void {}
  isAttached(): boolean {
    return false;
  }
  sendCommand(_c: string, _p?: unknown, _sessionId?: unknown): Promise<unknown> {
    return Promise.resolve({});
  }
}

// ---- webContents ----
let wcId = 0;
export class WebContents extends EventEmitter {
  id = ++wcId;
  mainFrame = { url: "http://localhost/" };
  session = { getUserAgent: () => "", setUserAgent(_ua: string) {} };
  navigationHistory = {
    getAllEntries(): { url: string; title: string }[] {
      return [];
    },
    goBack() {},
    goForward() {},
    canGoBack() {
      return false;
    },
    canGoForward() {
      return false;
    },
    clear() {},
    restore(_e: unknown) {},
  };
  readonly debugger = new Debugger();
  send(channel: string, ...args: any[]): void {
    broadcastEvent(channel, args.length <= 1 ? args[0] : args);
  }
  postMessage(_channel: string, _payload: unknown, _t?: unknown[]): void {
    broadcastEvent(_channel, _payload);
  }
  loadURL(_url: string): Promise<void> {
    return Promise.resolve();
  }
  loadFile(_f: string): Promise<void> {
    return Promise.resolve();
  }
  getURL(): string {
    return "";
  }
  getTitle(): string {
    return "";
  }
  isDestroyed(): boolean {
    return false;
  }
  isLoading(): boolean {
    return false;
  }
  isDevToolsOpened(): boolean {
    return false;
  }
  openDevTools(_o?: unknown): void {}
  closeDevTools(): void {}
  toggleDevTools(): void {}
  executeJavaScript<T>(code: string): Promise<T> {
    return Promise.reject(
      new Error(`executeJavaScript unavailable in sidecar: ${code.slice(0, 80)}`),
    );
  }
  insertText(_t: string): void {}
  insertCSS(_css: string, _options?: unknown): Promise<string> {
    return Promise.resolve("");
  }
  executeJavaScriptInIsolatedWorld<T>(_w: number, _code: string | { code: string }[]): Promise<T> {
    return Promise.reject(new Error("isolated worlds unavailable in sidecar"));
  }
  setWindowOpenHandler(
    _h: (details: { url: string }) => { action: string } | { action: string },
  ): void {}
  capturePage(_r?: unknown, _opts?: { stayHidden?: boolean }): Promise<NativeImage> {
    return Promise.resolve(new NativeImage());
  }
  focus(): void {}
  reload(): void {}
  goBack(): void {}
  goForward(): void {}
  stop(): void {}
  setAudioMuted(_m: boolean): void {}
  copy(): void {}
  paste(): void {}
  selectAll(): void {}
  unselect(): void {}
  startFind(_q: string, _o?: unknown) {
    return 0;
  }
  stopFind(_a: string) {}
  setZoomFactor(_z: number): void {}
  getZoomFactor(): number {
    return 1;
  }
}

// Browser tabs run on real Chromium targets via CDP (Tauri mode).
import { RemoteWebContentsView } from "./remote-view";

export { RemoteWebContentsView as WebContentsView };

// ---- BrowserWindow ----
export class BrowserWindow extends EventEmitter {
  static instances = new Set<BrowserWindow>();
  webContents = mainWebContents;
  contentView = {
    addChildView: (_v: RemoteWebContentsView) => {},
    removeChildView: (_v: RemoteWebContentsView) => {},
    children: [] as RemoteWebContentsView[],
    setBounds(_b: unknown) {},
    getBounds() {
      return { x: 0, y: 0, width: 0, height: 0 };
    },
  };
  constructor(_o?: unknown) {
    super();
    BrowserWindow.instances.add(this);
    void this.refreshNativeWindowState().catch(() => undefined);
  }
  static getAllWindows(): BrowserWindow[] {
    return [...BrowserWindow.instances];
  }
  static fromWebContents(_wc: WebContents) {
    return [...BrowserWindow.instances][0] ?? null;
  }
  loadURL(u: string) {
    return this.webContents.loadURL(u);
  }
  loadFile(f: string) {
    return this.webContents.loadFile(f);
  }
  override on = super.on.bind(this);
  isDestroyed() {
    return false;
  }
  private nativeWindowStateCache = {
    maximized: false,
    minimized: false,
    visible: true,
    focused: true,
  };

  async refreshNativeWindowState() {
    const { getNativeWindowState } = await import("./window-controls-reverse");
    this.applyNativeWindowState(await getNativeWindowState());
    return this.nativeWindowStateCache;
  }

  applyNativeWindowState(state: {
    maximized: boolean;
    minimized: boolean;
    visible: boolean;
    focused: boolean;
  }): void {
    const previous = this.nativeWindowStateCache;
    this.nativeWindowStateCache = { ...state };
    if (state.minimized !== previous.minimized) {
      this.emit(state.minimized ? "minimize" : "restore");
    }
    if (state.visible !== previous.visible) {
      this.emit(state.visible ? "show" : "hide");
    }
    if (state.focused !== previous.focused) {
      this.emit(state.focused ? "focus" : "blur");
    }
  }

  isMinimized() {
    return this.nativeWindowStateCache.minimized;
  }
  isMaximized() {
    return this.nativeWindowStateCache.maximized;
  }
  isFocused() {
    return this.nativeWindowStateCache.focused;
  }
  isVisible() {
    return this.nativeWindowStateCache.visible;
  }
  isFullScreen() {
    return false;
  }
  restore() {
    void import("./window-controls-reverse")
      .then(({ restoreNativeWindow }) => restoreNativeWindow())
      .then(() => this.refreshNativeWindowState())
      .catch(() => undefined);
  }
  focus() {}
  blur() {}
  show() {}
  hide() {}
  close() {
    BrowserWindow.instances.delete(this);
    this.emit("closed");
  }
  destroy() {
    this.close();
  }
  minimize() {
    void import("./window-controls-reverse")
      .then(({ minimizeNativeWindow }) => minimizeNativeWindow())
      .then(() => this.refreshNativeWindowState())
      .catch(() => undefined);
  }
  maximize() {}
  unmaximize() {}
  setBounds(_b: unknown) {}
  getBounds() {
    return { x: 0, y: 0, width: 1440, height: 900 };
  }
  getContentBounds() {
    return this.getBounds();
  }
  setSize(_w: number, _h: number) {}
  getSize() {
    return [1440, 900];
  }
  setTitle(_t: string) {}
  setMenu(_m: unknown) {}
  setAutoHideMenuBar(_h: boolean) {}
  setWindowButtonVisibility(_v: boolean) {}
  setBackgroundColor(_c: string) {}
  setOpacity(_o: number) {}
  setAlwaysOnTop(_a: boolean) {}
  setVibrancy(_v: string | null) {}
  setBackgroundMaterial(_m: string) {}
  setTitleBarOverlay(_o: unknown) {}
  setContentSize(_w: number, _h: number) {}
  getContentSize() {
    return [1440, 900];
  }
  webContentsId() {
    return this.webContents.id;
  }
}

// ---- ipcMain ----
export interface BrowserWindowConstructorOptions {
  width?: number;
  height?: number;
  frame?: boolean;
  transparent?: boolean;
  backgroundColor?: string;
  accentColor?: string | boolean;
  backgroundMaterial?: string;
  thickFrame?: boolean;
  roundedCorners?: boolean;
  titleBarStyle?: string;
  titleBarOverlay?: { color?: string; symbolColor?: string; height?: number } | boolean;
  trafficLightPosition?: { x: number; y: number };
  vibrancy?: string;
  visualEffectState?: string;
  show?: boolean;
  [key: string]: unknown;
}

type IpcHandler = (event: IpcMainInvokeEvent, ...args: any[]) => unknown;
const handlers = new Map<string, IpcHandler>();
const ipcListeners = new Map<string, Set<IpcHandler>>();

export const ipcMain = {
  handle(channel: string, handler: IpcHandler): void {
    handlers.set(channel, handler);
  },
  handleOnce(channel: string, handler: IpcHandler): void {
    handlers.set(channel, handler);
  },
  removeHandler(channel: string): void {
    handlers.delete(channel);
  },
  on(channel: string, listener: IpcHandler): void {
    let set = ipcListeners.get(channel);
    if (!set) {
      set = new Set();
      ipcListeners.set(channel, set);
    }
    set.add(listener);
  },
  once(channel: string, listener: IpcHandler): void {
    this.on(channel, listener);
  },
  removeListener(channel: string, listener: IpcHandler): void {
    ipcListeners.get(channel)?.delete(listener);
  },
};
export type IpcMain = typeof ipcMain;

/** Shared webContents used as the event sender for RPC-dispatched invokes.
 * Registered with registerTrustedSender() at boot so assertTrustedSender passes. */
export const mainWebContents = new WebContents();

export function setTrustedRendererUrl(url: string): void {
  mainWebContents.mainFrame = { url };
}

const rev003BrowserDiagnosticChannels = new Set([
  "browser:list-tabs",
  "browser:set-bounds",
  "browser:show",
]);

function rev003DiagnosticNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rev003DiagnosticString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function rev003DiagnosticBounds(value: unknown): {
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
} {
  const bounds =
    value && typeof value === "object"
      ? (value as { x?: unknown; y?: unknown; width?: unknown; height?: unknown })
      : {};
  return {
    x: rev003DiagnosticNumber(bounds.x),
    y: rev003DiagnosticNumber(bounds.y),
    width: rev003DiagnosticNumber(bounds.width),
    height: rev003DiagnosticNumber(bounds.height),
  };
}

function logRev003BrowserIpcDiagnostic(
  channel: string,
  args: unknown[],
  outcome: "error" | "received" | "success",
): void {
  if (process.env.MODUS_REV003_HIDDEN_VIEW_PROBE !== "1") return;
  if (!rev003BrowserDiagnosticChannels.has(channel)) return;
  const input = args[0] && typeof args[0] === "object" ? (args[0] as Record<string, unknown>) : {};
  console.log(
    `[rev003-bounds-diag] ${JSON.stringify({
      schemaVersion: 1,
      phase: "ipc-invoke",
      channel,
      tabId: rev003DiagnosticString(input.tabId),
      workspaceId: rev003DiagnosticString(input.workspaceId),
      outcome,
      elapsedMs: null,
      bounds: rev003DiagnosticBounds(input.bounds),
      windowVisible: null,
      windowMinimized: null,
      windowFocused: null,
      windowBounds: rev003DiagnosticBounds(undefined),
    })}`,
  );
}

export async function __invokeIpc(channel: string, args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No IPC handler for channel "${channel}"`);
  const event = { sender: mainWebContents, senderFrame: mainWebContents.mainFrame };
  const diagnose =
    process.env.MODUS_REV003_HIDDEN_VIEW_PROBE === "1" &&
    rev003BrowserDiagnosticChannels.has(channel);
  if (!diagnose) return await handler(event, ...args);
  logRev003BrowserIpcDiagnostic(channel, args, "received");
  try {
    const result = await handler(event, ...args);
    logRev003BrowserIpcDiagnostic(channel, args, "success");
    return result;
  } catch (error) {
    logRev003BrowserIpcDiagnostic(channel, args, "error");
    throw error;
  }
}

export function __ipcHas(channel: string): boolean {
  return handlers.has(channel);
}

// ---- dialog ----
function execText(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, (err, stdout) => {
      resolve(err ? null : stdout.trim());
    });
  });
}

async function zenity(args: string[]): Promise<string | null> {
  return execText("zenity", args);
}

async function osa(script: string): Promise<string | null> {
  return execText("osascript", ["-e", script]);
}

export const dialog = {
  async showOpenDialog(
    opts: {
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      properties?: string[];
    } = {},
  ) {
    const props = opts.properties ?? ["openFile"];
    const directory = props.includes("openDirectory");
    const multi = props.includes("multiSelections");
    let out: string | null = null;
    if (process.platform === "darwin") {
      out = await osa(
        directory
          ? `POSIX path of (choose folder${opts.title ? ` with prompt ${JSON.stringify(opts.title)}` : ""})`
          : `POSIX path of (choose file${opts.title ? ` with prompt ${JSON.stringify(opts.title)}` : ""})`,
      );
    } else if (process.platform === "win32") {
      // no native picker wired; fall through to canceled
    } else {
      const args = ["--file-selection", `--title=${opts.title ?? "Open"}`];
      if (directory) args.push("--directory");
      if (multi) args.push("--multiple", "--separator=\n");
      if (opts.defaultPath) args.push(`--filename=${opts.defaultPath}`);
      for (const f of opts.filters ?? []) {
        args.push(`--file-filter=${f.name} | ${f.extensions.map((e) => `*.${e}`).join(" ")}`);
      }
      out = await zenity(args);
    }
    if (!out) return { canceled: true, filePaths: [] };
    return { canceled: false, filePaths: out.split("\n").filter(Boolean) };
  },
  async showSaveDialog(
    _win: unknown,
    opts: {
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
    } = {},
  ) {
    let out: string | null = null;
    if (process.platform === "darwin") {
      const name = opts.defaultPath ? (opts.defaultPath.split("/").pop() ?? "file") : "file";
      out = await osa(
        `POSIX path of (choose file name${opts.title ? ` with prompt ${JSON.stringify(opts.title)}` : ""} default name ${JSON.stringify(name)})`,
      );
    } else if (process.platform === "win32") {
      // canceled
    } else {
      const args = [
        "--file-selection",
        "--save",
        "--confirm-overwrite",
        `--title=${opts.title ?? "Save"}`,
      ];
      if (opts.defaultPath) args.push(`--filename=${opts.defaultPath}`);
      for (const f of opts.filters ?? []) {
        args.push(`--file-filter=${f.name} | ${f.extensions.map((e) => `*.${e}`).join(" ")}`);
      }
      out = await zenity(args);
    }
    if (!out) return { canceled: true, filePath: "" };
    return { canceled: false, filePath: out };
  },
  async showMessageBox(_opts: unknown) {
    return { response: 0 };
  },
  showMessageBoxSync(_opts: unknown) {
    return 0;
  },
  showErrorBox(title: string, content: string) {
    console.error(`[dialog.showErrorBox] ${title}: ${content}`);
  },
  showCertificateTrustDialog() {},
};

// ---- shell ----
function opener(): string {
  if (process.platform === "darwin") return "open";
  if (process.platform === "win32") return "explorer";
  return "xdg-open";
}
export const shell = {
  async openExternal(url: string): Promise<void> {
    execFile(opener(), [url], () => {});
  },
  async openPath(path: string): Promise<string> {
    execFile(opener(), [path], () => {});
    return "";
  },
  showItemInFolder(path: string): void {
    execFile(opener(), [join(path, "..")], () => {});
  },
  async trashItem(path: string): Promise<void> {
    execFile("gio", ["trash", path], () => {});
  },
  beep() {},
  writeShortcutLink() {},
  readShortcutLink() {
    return {};
  },
};

// ---- nativeTheme ----
// Probes the real OS appearance (gsettings / defaults / registry) and polls
// while themeSource is "system" so "updated" fires on OS theme changes.
function probeSystemDark(): boolean {
  try {
    if (process.platform === "darwin") {
      const probe = spawnSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return darkFromDarwinAppleInterfaceProbe({
        status: probe.status,
        stdout: probe.stdout ?? "",
        stderr: probe.stderr ?? "",
        failedToLaunch: Boolean(probe.error),
      });
    }
    if (process.platform === "win32") {
      const out = execFileSync(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
          "/v",
          "AppsUseLightTheme",
        ],
        { encoding: "utf8", windowsHide: true },
      );
      return !/0x1/i.test(out);
    }
    const out = execFileSync("gsettings", ["get", "org.gnome.desktop.interface", "color-scheme"], {
      encoding: "utf8",
    }).trim();
    return out.includes("prefer-dark");
  } catch {
    return true;
  }
}

class NativeThemeShim extends EventEmitter {
  #source: "system" | "light" | "dark" = "system";
  #systemDark = probeSystemDark();

  constructor() {
    super();
    const timer = setInterval(() => {
      if (this.#source !== "system") return;
      const dark = probeSystemDark();
      if (dark !== this.#systemDark) {
        this.#systemDark = dark;
        this.emit("updated");
      }
    }, 5_000);
    timer.unref();
  }

  get themeSource(): "system" | "light" | "dark" {
    return this.#source;
  }
  set themeSource(source: "system" | "light" | "dark") {
    if (source === this.#source) return;
    this.#source = source;
    this.#systemDark = probeSystemDark();
    this.emit("updated");
  }

  get shouldUseDarkColors(): boolean {
    return this.#source === "dark" || (this.#source === "system" && this.#systemDark);
  }
  get shouldUseDarkColorsForSystemIntegratedUI(): boolean {
    return this.shouldUseDarkColors;
  }
  shouldDifferentiateWithoutColor = false;
  shouldUseHighContrastColors = false;
  shouldUseInvertedColorScheme = false;
  prefersReducedTransparency = false;
  inForcedColorsMode = false;
}
export const nativeTheme = new NativeThemeShim();
export type NativeTheme = NativeThemeShim;

// ---- powerMonitor ----
// Node has no suspend/resume hook; detect sleep by watching for clock jumps
// between timer ticks (interval that should fire every 15s taking minutes).
class PowerMonitorShim extends EventEmitter {
  #lastTick = Date.now();

  constructor() {
    super();
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - this.#lastTick > 45_000) {
        this.emit("suspend");
        this.emit("resume");
      }
      this.#lastTick = now;
    }, 15_000);
    timer.unref();
  }

  getSystemIdleTime() {
    return 0;
  }
  getSystemIdleState(_t: number) {
    return "active";
  }
}
export const powerMonitor = new PowerMonitorShim();

// ---- safeStorage (AES-GCM; key custody in the OS keychain via reverse RPC) ----
//
// Legacy installs kept the key in plaintext `userData/.storage-key` next to the
// ciphertexts. The key bytes now live in the OS keychain — migrated, never
// rotated, so existing ciphertexts stay decryptable. No new plaintext key file
// is ever written. Linux without a secret-service daemon has no OS-backed
// store: resolution fails closed with an explicit error instead of degrading
// to plaintext.
function deriveStorageKey(hex: string): Buffer {
  return scryptSync(hex + hostname() + userInfo().username, "modus", 32);
}

let cachedKeyHex: string | undefined;
let keyResolutionPromise: Promise<string> | undefined;
let cachedBackend: import("./storage-key").StorageKeychainBackend | null | undefined;

// Captured once and scrubbed from the process environment immediately: the
// reverse-RPC token is a bearer credential for the OS keychain, and any child
// process inheriting it could exfiltrate the storage key. Scrubbing at import
// time covers every spawn path, including ones that inherit env implicitly.
const KEYCHAIN_REVERSE_PORT = process.env.MODUS_KEYCHAIN_REVERSE_PORT;
const KEYCHAIN_REVERSE_TOKEN = process.env.MODUS_KEYCHAIN_REVERSE_TOKEN;
const CAPTURED_TERMINAL_REVERSE_PORT = process.env.MODUS_TERMINAL_REVERSE_PORT;
const CAPTURED_TERMINAL_REVERSE_TOKEN = process.env.MODUS_TERMINAL_REVERSE_TOKEN;
const CAPTURED_CDP_POLICY_REVERSE_PORT = process.env.MODUS_CDP_POLICY_REVERSE_PORT;
const CAPTURED_CDP_POLICY_REVERSE_TOKEN = process.env.MODUS_CDP_POLICY_REVERSE_TOKEN;
const CAPTURED_KIRI_RUNTIME_REVERSE_PORT = process.env.MODUS_KIRI_RUNTIME_REVERSE_PORT;
const CAPTURED_KIRI_RUNTIME_REVERSE_TOKEN = process.env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN;
const CAPTURED_WINDOW_CONTROLS_REVERSE_PORT = process.env.MODUS_WINDOW_CONTROLS_REVERSE_PORT;
const CAPTURED_WINDOW_CONTROLS_REVERSE_TOKEN = process.env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN;
delete process.env.MODUS_KEYCHAIN_REVERSE_PORT;
delete process.env.MODUS_KEYCHAIN_REVERSE_TOKEN;
delete process.env.MODUS_TERMINAL_REVERSE_PORT;
delete process.env.MODUS_TERMINAL_REVERSE_TOKEN;
delete process.env.MODUS_CDP_POLICY_REVERSE_PORT;
delete process.env.MODUS_CDP_POLICY_REVERSE_TOKEN;
delete process.env.MODUS_KIRI_RUNTIME_REVERSE_PORT;
delete process.env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN;
delete process.env.MODUS_WINDOW_CONTROLS_REVERSE_PORT;
delete process.env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN;

/** Terminal reverse coordinates captured before the module-level scrub. */
export function capturedTerminalReverseEnv(): {
  port: string | undefined;
  token: string | undefined;
} {
  return { port: CAPTURED_TERMINAL_REVERSE_PORT, token: CAPTURED_TERMINAL_REVERSE_TOKEN };
}

/** CDP policy reverse coordinates captured before the module-level scrub. */
export function capturedCdpPolicyReverseEnv(): {
  port: string | undefined;
  token: string | undefined;
} {
  return { port: CAPTURED_CDP_POLICY_REVERSE_PORT, token: CAPTURED_CDP_POLICY_REVERSE_TOKEN };
}

/** Kiri RuntimeManager reverse coordinates captured before the module-level scrub. */
export function capturedKiriRuntimeReverseEnv(): {
  port: string | undefined;
  token: string | undefined;
} {
  return { port: CAPTURED_KIRI_RUNTIME_REVERSE_PORT, token: CAPTURED_KIRI_RUNTIME_REVERSE_TOKEN };
}

/** Native Tauri window controls reverse coordinates captured before the module-level scrub. */
export function capturedWindowControlsReverseEnv(): {
  port: string | undefined;
  token: string | undefined;
} {
  return {
    port: CAPTURED_WINDOW_CONTROLS_REVERSE_PORT,
    token: CAPTURED_WINDOW_CONTROLS_REVERSE_TOKEN,
  };
}

/** Env for child processes with reverse credentials stripped, even if some
 * code re-sets them later — belt and braces on top of the import-time scrub. */
export function scrubbedChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.MODUS_KEYCHAIN_REVERSE_PORT;
  delete env.MODUS_KEYCHAIN_REVERSE_TOKEN;
  delete env.MODUS_TERMINAL_REVERSE_PORT;
  delete env.MODUS_TERMINAL_REVERSE_TOKEN;
  delete env.MODUS_CDP_POLICY_REVERSE_PORT;
  delete env.MODUS_CDP_POLICY_REVERSE_TOKEN;
  delete env.MODUS_KIRI_RUNTIME_REVERSE_PORT;
  delete env.MODUS_KIRI_RUNTIME_REVERSE_TOKEN;
  delete env.MODUS_WINDOW_CONTROLS_REVERSE_PORT;
  delete env.MODUS_WINDOW_CONTROLS_REVERSE_TOKEN;
  return env;
}

function keychainBackend(): import("./storage-key").StorageKeychainBackend | undefined {
  if (cachedBackend !== undefined) {
    return cachedBackend ?? undefined;
  }
  const port = Number(KEYCHAIN_REVERSE_PORT ?? "");
  const token = KEYCHAIN_REVERSE_TOKEN;
  if (Number.isInteger(port) && port > 0 && token) {
    cachedBackend = createReverseKeychainBackend({ port, token });
  } else if (process.env.MODUS_KEYCHAIN_INMEMORY === "1") {
    // Explicit headless/development seam — never set in production.
    cachedBackend = createInMemoryKeychainBackend();
  } else {
    cachedBackend = null;
  }
  return cachedBackend ?? undefined;
}

function resolveKeyHexAsync(): Promise<string> {
  if (cachedKeyHex !== undefined) {
    return Promise.resolve(cachedKeyHex);
  }
  // Concurrent callers share one migration — re-entry cannot double-write.
  keyResolutionPromise ??= (async () => {
    const backend = keychainBackend();
    if (!backend) {
      throw new Error(
        "OS-backed secret storage is unavailable: the keychain bridge is not configured, so secrets cannot be encrypted or decrypted safely.",
      );
    }
    const hex = await resolveStorageKeyHex({
      userDataPath: dataRoot,
      backend,
      derive: deriveStorageKey,
    });
    cachedKeyHex = hex;
    return hex;
  })().catch((error) => {
    keyResolutionPromise = undefined;
    throw error;
  });
  return keyResolutionPromise;
}

function storageKeySync(): Buffer {
  if (cachedKeyHex !== undefined) {
    return deriveStorageKey(cachedKeyHex);
  }
  // Legacy compatibility for synchronous callers before the async migration
  // has run: an existing plaintext key may still be read, but no new plaintext
  // key is ever created.
  const keyFile = join(dataRoot, ".storage-key");
  if (existsSync(keyFile)) {
    return deriveStorageKey(readFileSync(keyFile, "utf8").trim());
  }
  throw new Error(
    "Synchronous encryption is unavailable before the OS keychain key resolution; use the async safeStorage API.",
  );
}
function encWithKey(key: Buffer, text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(text, "utf8"), c.final(), c.getAuthTag()]);
}
function decWithKey(key: Buffer, buf: Buffer): string {
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString("utf8");
}
export const safeStorage = {
  isEncryptionAvailable: () =>
    cachedKeyHex !== undefined || existsSync(join(dataRoot, ".storage-key")),
  isAsyncEncryptionAvailable: async () =>
    (await probeKeychainAvailability(keychainBackend())).available,
  encryptString: (t: string) => encWithKey(storageKeySync(), t),
  decryptString: (b: Buffer) => decWithKey(storageKeySync(), b),
  encryptStringAsync: async (t: string) =>
    encWithKey(deriveStorageKey(await resolveKeyHexAsync()), t),
  decryptStringAsync: async (b: Buffer) => ({
    result: decWithKey(deriveStorageKey(await resolveKeyHexAsync()), b),
    shouldReEncrypt: false,
  }),
};

// ---- net ----
export const net = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
  request: (_opts: unknown) => {
    throw new Error("net.request not implemented in sidecar");
  },
  isOnline: () => true,
};

// ---- protocol / session / screen / clipboard / menu / notification ----
export const protocol = {
  handle(_scheme: string, _handler: (request: Request) => Response | Promise<Response>) {},
  registerSchemesAsPrivileged(_schemes: unknown[]) {},
  interceptFileProtocol() {
    return true;
  },
  registerFileProtocol() {
    return true;
  },
};

export class Session extends EventEmitter {
  static fromPartition() {
    return new Session();
  }
  getUserAgent() {
    return "";
  }
  setUserAgent(_ua: string) {}
  setDownloadPath(_p: string) {}
  clearCache() {
    return Promise.resolve();
  }
  setPermissionRequestHandler(
    _h: (
      webContents: WebContents,
      permission: string,
      callback: (granted: boolean) => void,
    ) => void,
  ): void {}
  setPermissionCheckHandler(_h: (webContents: WebContents, permission: string) => boolean): void {}
  setSpellCheckerLanguages(_langs: string[]): void {}
  get availableSpellCheckerLanguages(): string[] {
    return [];
  }
  webRequest = {
    onBeforeSendHeaders(
      _f:
        | ((
            details: { requestHeaders?: Record<string, string> },
            callback: (r: { requestHeaders?: Record<string, string> }) => void,
          ) => void)
        | { urls: string[] },
      _h?: (
        details: { requestHeaders?: Record<string, string> },
        callback: (r: { requestHeaders?: Record<string, string> }) => void,
      ) => void,
    ) {},
    onHeadersReceived(_f: unknown, _h?: unknown) {},
  };
}
export const session = { defaultSession: new Session(), fromPartition: Session.fromPartition };

export const screen = {
  getPrimaryDisplay() {
    return {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
      size: { width: 1920, height: 1080 },
      workAreaSize: { width: 1920, height: 1040 },
    };
  },
  getAllDisplays() {
    return [this.getPrimaryDisplay()];
  },
  getCursorScreenPoint() {
    return { x: 0, y: 0 };
  },
  getDisplayNearestPoint(_p: { x: number; y: number }) {
    return this.getPrimaryDisplay();
  },
  on: () => screen,
};

export class NativeImage {
  private buf: Buffer = Buffer.alloc(0);
  static createFromPath(_p: string) {
    return new NativeImage();
  }
  static createFromBuffer(b: Buffer) {
    const i = new NativeImage();
    i.buf = b;
    return i;
  }
  static createFromDataURL(_d: string) {
    return new NativeImage();
  }
  toPNG() {
    return this.buf;
  }
  toJPEG() {
    return this.buf;
  }
  toDataURL() {
    return "";
  }
  isEmpty() {
    return this.buf.length === 0;
  }
  getSize() {
    return { width: 0, height: 0 };
  }
}
export const nativeImage = NativeImage;

export const clipboard = {
  readText: () => "",
  writeText: (_t: string) => {},
  readImage: () => new NativeImage(),
  writeImage: (_i: NativeImage) => {},
  clear: () => {},
  availableFormats: () => [] as string[],
  has: () => false,
  write: (_items: ClipboardItem[]) => {},
  read: () => [] as ClipboardItem[],
};
export class ClipboardItem {
  items: Record<string, Buffer | string | Blob>;
  constructor(items: Record<string, Buffer | string | Blob>) {
    this.items = items;
  }
  getType(_type: string) {
    return this.items[_type];
  }
  hasType(type: string) {
    return type in this.items;
  }
  getTypes() {
    return Object.keys(this.items);
  }
}

export interface MenuItemConstructorOptions {
  label?: string;
  role?: string;
  type?: string;
  submenu?: MenuItemConstructorOptions[];
  click?: (...args: unknown[]) => void;
  enabled?: boolean;
  accelerator?: string;
  checked?: boolean;
  visible?: boolean;
  id?: string;
  [key: string]: unknown;
}
export const Menu = {
  setApplicationMenu: (_m: unknown) => {},
  getApplicationMenu: () => null,
  buildFromTemplate: (t: MenuItemConstructorOptions[]) => ({
    items: t,
    popup: () => {},
  }),
  sendActionToFirstResponder: (_a: string) => {},
};

export class Notification extends EventEmitter {
  static isSupported() {
    return true;
  }
  constructor(private readonly options?: { title?: string; body?: string; silent?: boolean }) {
    super();
  }
  show(): void {
    const title = this.options?.title ?? "Praxis";
    const body = this.options?.body ?? "";
    try {
      if (process.platform === "darwin") {
        execFile("osascript", [
          "-e",
          `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`,
        ]);
      } else if (process.platform === "win32") {
        const ps = `Add-Type -AssemblyName System.Windows.Forms; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(4000,${JSON.stringify(title)},${JSON.stringify(body)},'Info'); Start-Sleep 4; $n.Dispose()`;
        execFile("powershell", ["-NoProfile", "-Command", ps], { windowsHide: true }, () => {});
      } else {
        execFile("notify-send", [title, body]);
      }
    } catch {
      // Notifications are best-effort.
    }
    queueMicrotask(() => this.emit("show"));
  }
  close(): void {
    this.emit("close");
  }
}

// ---- utilityProcess ----
export const utilityProcess = {
  fork(
    modulePath: string,
    args: string[] = [],
    options?: { stdio?: string; env?: NodeJS.ProcessEnv; serviceName?: string },
  ) {
    const child = spawn(process.execPath, [modulePath, ...args], {
      stdio:
        options?.stdio === "inherit"
          ? ["inherit", "inherit", "inherit", "ipc"]
          : ["pipe", "pipe", "pipe", "ipc"],
      env: scrubbedChildEnv({ ...process.env, ...options?.env }),
      windowsHide: true,
    }) as ChildProcess & { postMessage: (m: unknown) => void };
    child.postMessage = (m: unknown) => child.send?.(m as Serializable);
    return child;
  },
};

export interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type IpcMainInvokeEvent = {
  sender: WebContents;
  senderFrame: { url: string } | null;
};

export default {
  app,
  BrowserWindow,
  WebContents,
  WebContentsView: RemoteWebContentsView,
  ipcMain,
  dialog,
  shell,
  nativeTheme,
  powerMonitor,
  safeStorage,
  net,
  protocol,
  Session,
  session,
  screen,
  clipboard,
  nativeImage,
  Menu,
  Notification,
  utilityProcess,
  Debugger,
};
