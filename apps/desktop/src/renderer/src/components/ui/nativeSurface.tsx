import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

/**
 * Coordinates native-view occlusion for full-screen DOM overlays.
 *
 * Electron `WebContentsView`s (the embedded browser tabs) are composited by the
 * OS compositor *above* the renderer's DOM, so a `z-index` can never place a
 * DOM layer over them. Any full-screen DOM overlay — image lightbox, visual
 * fullscreen, Streamdown mermaid fullscreen — would therefore be partially
 * covered by a visible browser view, and the overlay's dark backdrop wouldn't
 * dim it.
 *
 * The fix is cooperative: an overlay calls {@link useSuppressNativeSurface}
 * while it is on screen, which raises a reference-counted suppression flag; the
 * browser panel reads {@link useNativeSurfaceSuppressed} and hides its native
 * view whenever the count is non-zero, restoring it when the last overlay
 * closes. Reference counting means nested/stacked overlays compose correctly.
 *
 * The control function and the state are split across two contexts so that a
 * consumer of the (stable) control function never re-subscribes when the count
 * changes — acquiring suppression mustn't retrigger the acquiring effect.
 */
/** Streamdown's body-level mermaid fullscreen portal. */
export const STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR =
  ':scope > div.fixed.inset-0:has([data-streamdown="mermaid"])';

/** Suppression count after one acquire (+1) or release (-1, never below zero). */
export function nextNativeSurfaceCount(count: number, op: "acquire" | "release"): number {
  return op === "acquire" ? count + 1 : Math.max(0, count - 1);
}

/** Native views hide while any overlay holds suppression. */
export function nativeSurfaceSuppressed(count: number): boolean {
  return count > 0;
}

/**
 * Raises the count and returns an idempotent release: releasing twice (or
 * after a stacked overlay already released) only ever drops this lease once.
 */
export function acquireNativeSurfaceLease(
  update: (next: (count: number) => number) => void,
): () => void {
  update((current) => nextNativeSurfaceCount(current, "acquire"));
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    update((current) => nextNativeSurfaceCount(current, "release"));
  };
}

/** What the mermaid watcher does when the portal's presence is observed. */
export function nativeSurfaceSyncAction(
  open: boolean,
  holding: boolean,
): "acquire" | "release" | null {
  if (open && !holding) return "acquire";
  if (!open && holding) return "release";
  return null;
}

const NativeSurfaceControlContext = createContext<{ acquire(): () => void } | null>(null);
const NativeSurfaceStateContext = createContext<boolean>(false);

export function NativeSurfaceProvider({ children }: { children: ReactNode }) {
  const [count, setCount] = useState(0);

  // Stable for the provider's lifetime, so `useSuppressNativeSurface`'s effect
  // mounts/unmounts exactly once per overlay instead of churning on every count
  // change (which would otherwise release-and-reacquire in a loop).
  const control = useMemo(
    () => ({
      acquire(): () => void {
        return acquireNativeSurfaceLease(setCount);
      },
    }),
    [],
  );

  return (
    <NativeSurfaceControlContext.Provider value={control}>
      <NativeSurfaceStateContext.Provider value={nativeSurfaceSuppressed(count)}>
        <StreamdownMermaidFullscreenSuppress />
        {children}
      </NativeSurfaceStateContext.Provider>
    </NativeSurfaceControlContext.Provider>
  );
}

/**
 * Streamdown portals mermaid fullscreen to `document.body` (no React mount we own).
 * Watch that portal's presence — the authoritative open signal — and suppress
 * native BrowserViews the same way ImageViewer / VisualFullscreen do.
 */
function StreamdownMermaidFullscreenSuppress() {
  const control = useContext(NativeSurfaceControlContext);
  useLayoutEffect(() => {
    if (!control) {
      return;
    }
    let release: (() => void) | null = null;
    const isOpen = (): boolean =>
      Boolean(document.body.querySelector(STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR));
    const sync = (): void => {
      const action = nativeSurfaceSyncAction(isOpen(), release !== null);
      if (action === "acquire") {
        release = control.acquire();
      } else if (action === "release" && release) {
        release();
        release = null;
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true });
    return () => {
      observer.disconnect();
      release?.();
    };
  }, [control]);
  return null;
}

/** True when a DOM overlay is on top and native views must hide to stay behind it. */
export function useNativeSurfaceSuppressed(): boolean {
  return useContext(NativeSurfaceStateContext);
}

/**
 * While the calling component is mounted, suppress native views (hide embedded
 * browser tabs) so this overlay's backdrop covers everything. No-op outside a
 * {@link NativeSurfaceProvider}.
 */
export function useSuppressNativeSurface(): void {
  const control = useContext(NativeSurfaceControlContext);
  useLayoutEffect(() => control?.acquire(), [control]);
}
