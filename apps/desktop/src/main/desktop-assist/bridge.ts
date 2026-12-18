import { spawn } from "node:child_process";
import { win32 } from "node:path";
import { z } from "zod";
import linux from "./linux.py?raw";
import mac from "./macos.jxa?raw";
import windows from "./windows.ps1?raw";

const label = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const snapshot = z.object({ items: z.array(label).max(48) }).strict();
const outcome = z
  .object({
    kind: z.enum(["activated", "cancelled", "changed", "unavailable", "uncertain"]),
  })
  .strict();
type Outcome = z.infer<typeof outcome>;
export interface DesktopBridge {
  list(index?: number): Promise<string[]>;
  activate(index: number): Promise<Outcome>;
  close(): void;
}

// A short-lived OS helper retains the original accessibility objects and owns
// the final approval UI. Never resolve executables from the user's workspace.
export function helperSpec(platform: NodeJS.Platform, source: NodeJS.ProcessEnv, language: string) {
  const env: NodeJS.ProcessEnv = {
    PRAXIS_HOST_PID: String(process.ppid),
    PRAXIS_LANG: language,
  };
  function inherit(...names: string[]) {
    for (const name of names) if (source[name]) env[name] = source[name];
  }
  switch (platform) {
    case "linux":
      inherit(
        "HOME",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "LANG",
      );
      return { file: "/usr/bin/python3", args: ["-I", "-c", linux], env };
    case "darwin":
      inherit("HOME", "TMPDIR", "LANG");
      return { file: "/usr/bin/osascript", args: ["-l", "JavaScript", "-e", mac], env };
    case "win32": {
      inherit("SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA");
      const root = env.SystemRoot ?? "C:\\Windows";
      if (!/^[a-z]:\\/i.test(root)) throw new Error("Invalid system directory");
      const file = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      return {
        file,
        args: [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-STA",
          "-EncodedCommand",
          Buffer.from(windows, "utf16le").toString("base64"),
        ],
        env,
      };
    }
    default:
      throw new Error("Unsupported desktop");
  }
}

export function startBridge(language: string): DesktopBridge {
  const { file, args, env } = helperSpec(process.platform, process.env, language);
  const child = spawn(file, args, {
    env,
    cwd: process.platform === "win32" ? win32.dirname(file) : "/",
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let stopped = false;
  let pending: { accept(line: string): void; reject(reason: Error): void } | undefined;
  let buffer = "";
  function close() {
    if (stopped) return;
    stopped = true;
    pending?.reject(new Error("Desktop helper unavailable"));
    pending = undefined;
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  child.on("error", close).on("close", close);
  child.stdin.on("error", close);
  child.stdout.setEncoding("utf8");
  child.stdout.on("error", close).on("data", (chunk: string) => {
    buffer += chunk;
    if (!pending || buffer.length > 65536) return close();
    if (!buffer.includes("\n")) return;
    const line = buffer.trim();
    buffer = "";
    const request = pending;
    pending = undefined;
    request.accept(line);
  });
  async function exchange(index?: number, timeout = 10000) {
    if (stopped || pending) throw new Error("Desktop helper not ready");
    const timer = setTimeout(close, timeout);
    try {
      const line = await new Promise<string>((accept, reject) => {
        pending = { accept, reject };
        if (index !== undefined) child.stdin.write(`${String(index)}\n`);
      });
      return JSON.parse(line) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async list(index) {
      return snapshot.parse(await exchange(index)).items;
    },
    async activate(index) {
      return outcome.parse(await exchange(index, 45000));
    },
    close,
  };
}
