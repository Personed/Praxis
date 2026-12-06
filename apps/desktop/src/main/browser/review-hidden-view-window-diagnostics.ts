import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { getNativeWindowState } from "../../sidecar/window-controls-reverse";
import { infrastructureInconclusive } from "./review-hidden-control-error";

async function writeAtomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${process.pid}-${Date.now()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

/** Writes factual diagnostics for the real/native window path used by the
 * hidden-view driver. This is diagnostic evidence only; it never proves a
 * hidden transition by itself. */
export async function exportHiddenViewDriverWindowDisplayDiagnostics(input: {
  artifactRoot: string;
  virtualWindow: unknown;
  fixtureUrl?: string;
  env?: Record<string, string | undefined>;
  getWindowState?: typeof getNativeWindowState;
}): Promise<string> {
  try {
    if (!input.virtualWindow || typeof input.virtualWindow !== "object") {
      throw new Error("real virtual window is unavailable");
    }
    const root = resolve(input.artifactRoot);
    const path = join(root, "supporting", "driver-window-display-diagnostics.json");
    const env = input.env ?? process.env;
    const nativeWindowState = await (input.getWindowState ?? getNativeWindowState)();
    await writeAtomicJson(path, {
      schemaVersion: 1,
      kind: "rev003-hidden-view-driver-window-display-diagnostics",
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      displayServer: env.XDG_SESSION_TYPE ?? env.WAYLAND_DISPLAY ?? env.DISPLAY ?? "unknown",
      realVirtualWindowAvailable: true,
      nativeWindowState,
      ...(input.fixtureUrl ? { fixtureUrl: input.fixtureUrl } : {}),
    });
    return relative(root, path).split(sep).join("/");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(`driver/window/display diagnostics export failed: ${detail}`);
  }
}
