import { IconLayoutSidebarLeftExpand } from "@tabler/icons-react";
import { useSyncExternalStore } from "react";
import { useShellText } from "../../lib/shellText";
import type { HomeAsciiTheme } from "./asciiField";
import { HomeAsciiBackdrop } from "./HomeAsciiBackdrop";
import "./HomeStage.css";

function readBackdropTheme(): HomeAsciiTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function subscribeTheme(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-ui"],
  });
  return () => observer.disconnect();
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function readReducedMotion(): boolean {
  return typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION).matches ?? false);
}

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = typeof window === "undefined" ? undefined : window.matchMedia?.(REDUCED_MOTION);
  if (!query) return () => {};
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** `prefers-reduced-motion`, updated live when the OS setting changes. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false);
}

/** Backdrop tone of the active `<html data-theme>`: light, or dark for dark / dark-plus. */
export function useBackdropTheme(): HomeAsciiTheme {
  return useSyncExternalStore(subscribeTheme, readBackdropTheme, () => "dark");
}

export function HomeStage({
  active = true,
  sidebarOpen,
  onToggleSidebar,
}: {
  /** The home route is on screen; false stops the backdrop. */
  active?: boolean;
  sidebarOpen: boolean;
  onToggleSidebar(): void;
}) {
  const t = useShellText();
  const reducedMotion = usePrefersReducedMotion();
  const theme = useBackdropTheme();
  return (
    <div className="home-stage" data-testid="home-stage">
      <HomeAsciiBackdrop
        active={active}
        sidebarOpen={sidebarOpen}
        reducedMotion={reducedMotion}
        theme={theme}
      />
      <div className="home-stage-drag app-drag" aria-hidden="true" data-tauri-drag-region />
      <button
        type="button"
        className="home-stage-sidebar app-no-drag"
        aria-label={t("shell.openNavigation")}
        aria-expanded={sidebarOpen}
        onClick={onToggleSidebar}
      >
        <IconLayoutSidebarLeftExpand size={21} />
      </button>
    </div>
  );
}
