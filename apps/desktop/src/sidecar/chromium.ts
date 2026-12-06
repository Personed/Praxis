/**
 * Chromium process manager for the Tauri-mode browser.
 * Spawns one headless Chromium per sidecar; each "tab" (WebContentsView in
 * the shim) is a CDP target in a per-workspace browser context.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CdpConnection } from "./cdp-client";

const dataRoot = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "modus");

const bundledChromium = () => {
  const resourcesPath = process.resourcesPath;
  if (!resourcesPath) return undefined;
  const name = process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
  return join(resourcesPath, "bin", "chrome-headless-shell", name);
};

const COMMAND_CANDIDATES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "msedge",
  "brave-browser",
  "brave",
];

function applicationCandidates(): string[] {
  if (process.platform === "darwin") {
    const apps = (name: string, binary: string) => [
      join("/Applications", name, "Contents", "MacOS", binary),
      join(homedir(), "Applications", name, "Contents", "MacOS", binary),
    ];
    return [
      ...apps("Google Chrome.app", "Google Chrome"),
      ...apps("Chromium.app", "Chromium"),
      ...apps("Microsoft Edge.app", "Microsoft Edge"),
      ...apps("Brave Browser.app", "Brave Browser"),
    ];
  }
  if (process.platform === "win32") {
    const roots = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA,
    ].filter((value): value is string => Boolean(value));
    const installs = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Chromium", "Application", "chrome.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
    ];
    return roots.flatMap((root) => installs.map((parts) => join(root, ...parts)));
  }
  return [];
}

function executableCandidate(path: string | undefined): string | undefined {
  return path && existsSync(path) ? path : undefined;
}

function commandCandidate(command: string): string | undefined {
  try {
    const locator = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(locator, [command], { encoding: "utf8", windowsHide: true }).trim();
    return out.split(/\r?\n/).find(Boolean);
  } catch {
    return undefined;
  }
}

export class ChromiumManager {
  private child: ChildProcess | null = null;
  private conn: CdpConnection | null = null;
  private starting: Promise<CdpConnection> | null = null;
  private readonly contexts = new Map<string, string>();
  private realBrowserVersion: string | null = null;
  private readonly browserEventListeners = new Set<
    (event: { method: string; params: Record<string, unknown> }) => void
  >();

  private findBinary(): string | null {
    for (const candidate of [process.env.MODUS_CHROMIUM_PATH, bundledChromium()]) {
      const resolved = executableCandidate(candidate);
      if (resolved) return resolved;
    }
    for (const candidate of applicationCandidates()) {
      const resolved = executableCandidate(candidate);
      if (resolved) return resolved;
    }
    for (const command of COMMAND_CANDIDATES) {
      const resolved = commandCandidate(command);
      if (resolved) return resolved;
    }
    return null;
  }

  /** Connect to an already-running Chromium whose DevToolsActivePort file is fresh. */
  private adoptRunningBrowser(profileDir: string): Promise<CdpConnection> | null {
    try {
      const [port, wsPath] = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8")
        .split("\n")
        .map((l) => l.trim());
      if (!port || !wsPath) return null;
      return CdpConnection.connect(`ws://127.0.0.1:${port}${wsPath}`).then(
        (conn) => {
          conn.onClose(() => {
            this.conn = null;
            this.contexts.clear();
            this.realBrowserVersion = null;
          });
          conn.onEvent((event) => this.emitBrowserEvent(event));
          void conn.send("Target.setDiscoverTargets", { discover: true }).catch(() => undefined);
          return conn;
        },
        () => {
          throw new Error("unreachable");
        },
      );
    } catch {
      return null;
    }
  }

  /** Remove Singleton* lock files left behind by a crashed/killed Chromium. */
  private clearStaleProfileLock(profileDir: string): void {
    try {
      const lock = join(profileDir, "SingletonLock");
      const target = readlinkSync(lock); // "<hostname>-<pid>"
      const pid = Number(target.split("-").pop());
      if (Number.isFinite(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          return; // a live Chromium owns this profile
        } catch {
          // dead owner: drop the locks
        }
      }
      for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
        rmSync(join(profileDir, name), { force: true });
      }
    } catch {
      // no lock present
    }
  }

  /** Connect (spawn if needed) to the browser-level CDP endpoint. */
  async ensureBrowser(): Promise<CdpConnection> {
    if (this.conn && !this.conn.isClosed) {
      return this.conn;
    }
    if (this.starting) {
      return this.starting;
    }
    this.starting = this.start();
    try {
      this.conn = await this.starting;
      return this.conn;
    } finally {
      this.starting = null;
    }
  }

  private start(): Promise<CdpConnection> {
    const profileDir = join(dataRoot, "remote-browser");
    mkdirSync(profileDir, { recursive: true });

    // A Chromium that outlived its sidecar still owns the profile: adopt it via
    // the DevToolsActivePort file instead of fighting the singleton lock.
    const adopted = this.adoptRunningBrowser(profileDir)?.catch(() => null);
    if (adopted) {
      return adopted.then((conn) => conn ?? this.spawnBrowser(profileDir));
    }

    this.clearStaleProfileLock(profileDir);
    return this.spawnBrowser(profileDir);
  }

  private spawnBrowser(profileDir: string): Promise<CdpConnection> {
    const binary = this.findBinary();
    if (!binary) {
      return Promise.reject(
        new Error(
          "No Chromium/Chrome binary found. Set MODUS_CHROMIUM_PATH or install google-chrome.",
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const child = spawn(
        binary,
        [
          "--headless=new",
          "--remote-debugging-port=0",
          "--remote-debugging-address=127.0.0.1",
          `--user-data-dir=${profileDir}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--hide-crash-restore-bubble",
          "--mute-audio",
          "--disable-features=Translate",
          "--force-device-scale-factor=1",
          "--disable-background-networking",
          "--disable-component-update",
          "about:blank",
        ],
        { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
      );
      this.child = child;

      let stderrBuf = "";
      const onExit = (code: number | null) => {
        this.child = null;
        this.conn = null;
        this.contexts.clear();
        this.realBrowserVersion = null;
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Chromium exited (code ${code ?? "?"}) before DevTools endpoint: ${stderrBuf.slice(-500)}`,
            ),
          );
        }
      };
      child.on("exit", onExit);

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Timed out waiting for Chromium DevTools endpoint."));
        }
      }, 20_000);

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          const wsUrl = match[1] ?? "";
          CdpConnection.connect(wsUrl).then(
            (conn) => {
              conn.onClose(() => onExit(null));
              conn.onEvent((event) => this.emitBrowserEvent(event));
              void conn
                .send("Target.setDiscoverTargets", { discover: true })
                .catch(() => undefined);
              resolve(conn);
            },
            (error) => reject(error instanceof Error ? error : new Error(String(error))),
          );
        }
      });
    });
  }

  /** BrowserContext per workspace partition (mirrors Electron `persist:` sessions). */
  async browserContextFor(partition: string): Promise<string | undefined> {
    const existing = this.contexts.get(partition);
    if (existing) {
      return existing;
    }
    const conn = await this.ensureBrowser();
    const { browserContextId } = await conn.send<{ browserContextId?: string }>(
      "Target.createBrowserContext",
      {},
    );
    if (browserContextId) {
      this.contexts.set(partition, browserContextId);
      void conn
        .send("Browser.setDownloadBehavior", {
          behavior: "deny",
          ...(browserContextId ? { browserContextId } : {}),
        })
        .catch(() => undefined);
      return browserContextId;
    }
    return undefined;
  }

  onBrowserEvent(
    listener: (event: { method: string; params: Record<string, unknown> }) => void,
  ): () => void {
    this.browserEventListeners.add(listener);
    return () => this.browserEventListeners.delete(listener);
  }

  emitBrowserEvent(event: { method: string; params: Record<string, unknown> }): void {
    for (const listener of this.browserEventListeners) {
      try {
        listener(event);
      } catch {
        // A throwing consumer (e.g. recents FK) must not kill the CDP pump.
      }
    }
  }

  async createTarget(partition: string, url: string): Promise<{ targetId: string }> {
    const conn = await this.ensureBrowser();
    const browserContextId = await this.browserContextFor(partition);
    const { targetId } = await conn.send<{ targetId: string }>("Target.createTarget", {
      url,
      ...(browserContextId ? { browserContextId } : {}),
    });
    return { targetId };
  }

  async attachTarget(targetId: string): Promise<string> {
    const conn = await this.ensureBrowser();
    const { sessionId } = await conn.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    return sessionId;
  }

  async closeTarget(targetId: string): Promise<void> {
    if (!this.conn || this.conn.isClosed) {
      throw new Error(
        "browser container removal cannot be confirmed without a live CDP connection",
      );
    }
    const conn = this.conn;
    const result = await conn.send<{ success?: boolean }>("Target.closeTarget", { targetId });
    if (result.success !== true) {
      throw new Error("browser container removal was not acknowledged factually by Chromium");
    }
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const { targetInfos } = await conn.send<{
        targetInfos?: Array<{ targetId?: string }>;
      }>("Target.getTargets");
      if (!Array.isArray(targetInfos)) {
        throw new Error(
          "browser target inventory was malformed while confirming container removal",
        );
      }
      if (!targetInfos.some((info) => info.targetId === targetId)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      "browser container removal remained ambiguous after Chromium close acknowledgement",
    );
  }

  connection(): CdpConnection | null {
    return this.conn;
  }

  /** Real browser version from the live browser target, not the policy catalog. */
  async browserVersion(): Promise<string | null> {
    if (this.realBrowserVersion) {
      return this.realBrowserVersion;
    }
    const conn = await this.ensureBrowser();
    const result = await conn.send<{ product?: string }>("Browser.getVersion", {});
    const version = result.product?.match(/(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? null;
    this.realBrowserVersion = version;
    return version;
  }

  dispose(): void {
    this.conn?.close();
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // ignore
    }
    this.child = null;
    this.conn = null;
    this.contexts.clear();
    this.realBrowserVersion = null;
  }
}

export const chromiumManager = new ChromiumManager();
