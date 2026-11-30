import { IconLayoutSidebarLeftExpand } from "@tabler/icons-react";
import { useReducedMotion } from "motion/react";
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
  const reducedMotion = useReducedMotion() ?? false;
  const theme = useBackdropTheme();
  return (
    <div className="home-stage" data-testid="home-stage">
      <HomeAsciiBackdrop active={active} reducedMotion={reducedMotion} theme={theme} />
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
