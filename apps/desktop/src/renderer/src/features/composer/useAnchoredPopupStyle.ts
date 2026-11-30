import { type CSSProperties, useLayoutEffect, useState } from "react";

export type AnchoredPopupKind = "mention" | "slash";

/**
 * Viewport-fixed style for composer popup menus. The menus are portalled out of
 * the prompt field because transformed/overflowing home surfaces (notably the
 * DOOM home) otherwise clip or cover the upward-opening list.
 */
export function anchoredPopupStyle(
  rect: { left: number; top: number; width: number },
  viewportHeight: number,
  kind: AnchoredPopupKind,
): CSSProperties {
  const bottom = viewportHeight - rect.top + (kind === "mention" ? 8 : 12);
  if (kind === "mention") {
    return {
      position: "fixed",
      zIndex: 80,
      left: rect.left + 4,
      bottom,
      width: 340,
      maxWidth: Math.max(180, rect.width - 8),
    };
  }
  return {
    position: "fixed",
    zIndex: 80,
    left: rect.left + 12,
    bottom,
    width: Math.max(180, rect.width - 24),
  };
}

export function useAnchoredPopupStyle(
  anchor: HTMLElement | null,
  kind: AnchoredPopupKind,
): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({ position: "fixed", zIndex: 80 });
  useLayoutEffect(() => {
    if (!anchor) return;
    const update = () => {
      setStyle(anchoredPopupStyle(anchor.getBoundingClientRect(), window.innerHeight, kind));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor, kind]);
  return style;
}
