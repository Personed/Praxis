import { capturedWindowControlsReverseEnv } from "./electron-shim";
import { ReverseRpcClient } from "./reverse-rpc";

export type NativeWindowState = {
  maximized: boolean;
  minimized: boolean;
  visible: boolean;
  focused: boolean;
};

let client: ReverseRpcClient | undefined;

function reverseClient(): ReverseRpcClient {
  if (!client) {
    const { port, token } = capturedWindowControlsReverseEnv();
    const parsed = Number(port ?? "");
    if (!Number.isInteger(parsed) || parsed <= 0 || !token) {
      throw new Error("Native window controls reverse RPC is unavailable.");
    }
    client = new ReverseRpcClient({ port: parsed, token });
  }
  return client;
}

export function nativeWindowControlsAvailable(): boolean {
  const { port, token } = capturedWindowControlsReverseEnv();
  return Boolean(Number(port ?? "") > 0 && token);
}

export async function getNativeWindowState(signal?: AbortSignal): Promise<NativeWindowState> {
  return await reverseClient().invoke<NativeWindowState>("get_state", {}, signal);
}

export async function minimizeNativeWindow(signal?: AbortSignal): Promise<void> {
  await reverseClient().invoke("minimize", {}, signal);
}

export async function restoreNativeWindow(signal?: AbortSignal): Promise<void> {
  await reverseClient().invoke("restore", {}, signal);
}

export async function hideNativeWindow(signal?: AbortSignal): Promise<void> {
  await reverseClient().invoke("hide", {}, signal);
}

export async function showNativeWindow(signal?: AbortSignal): Promise<void> {
  await reverseClient().invoke("show", {}, signal);
}

export type NativeWindowTransition = {
  type: "window_minimized" | "window_restored" | "window_hidden" | "window_shown";
  visibility: "visible" | "hidden";
  state: NativeWindowState;
};

/** Polls the real Tauri window state and reports factual transitions. The
 * reverse-RPC bridge is request/response only, so this sampler is the honest
 * sidecar representation; it never uses the legacy always-visible shim default.
 */
export function startNativeWindowStateMonitor(
  onTransition: (transition: NativeWindowTransition) => void,
  intervalMs = 200,
  onState?: (state: NativeWindowState) => void,
): () => void {
  let last: NativeWindowState | undefined;
  let sampling = Promise.resolve();
  const sample = (): void => {
    sampling = sampling.then(async () => {
      try {
        const state = await getNativeWindowState();
        onState?.(state);
        if (last) {
          if (state.minimized !== last.minimized) {
            onTransition({
              type: state.minimized ? "window_minimized" : "window_restored",
              visibility: state.minimized ? "hidden" : "visible",
              state,
            });
          }
          if (state.visible !== last.visible) {
            onTransition({
              type: state.visible ? "window_shown" : "window_hidden",
              visibility: state.visible ? "visible" : "hidden",
              state,
            });
          }
        }
        last = state;
      } catch {
        // A transient reverse-RPC failure must not fabricate visibility state.
      }
    });
  };
  const timer = setInterval(sample, Math.max(100, intervalMs));
  timer.unref?.();
  sample();
  return () => clearInterval(timer);
}
