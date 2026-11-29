import { type RefObject, useEffect, useRef, useState } from "react";

/** Pure scroll-edge dissolve flags used by the scroll/resize measurement effect. */
export function scrollFadeEdges(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): { bottom: boolean; top: boolean } {
  return {
    top: scrollTop > 1,
    bottom: scrollHeight - clientHeight - scrollTop > 1,
  };
}

/**
 * Scroll-edge dissolve flags for a scrollport. Pair with `.scroll-fade` and
 * `data-fade-top` / `data-fade-bottom` — mask lives on the scrollport itself.
 */
export function useScrollFade(): {
  ref: RefObject<HTMLDivElement | null>;
  fadeTop: boolean;
  fadeBottom: boolean;
} {
  const ref = useRef<HTMLDivElement>(null);
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      if (!el.isConnected) return;
      const edges = scrollFadeEdges(el.scrollTop, el.scrollHeight, el.clientHeight);
      setFadeTop((prev) => (prev === edges.top ? prev : edges.top));
      setFadeBottom((prev) => (prev === edges.bottom ? prev : edges.bottom));
    };

    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) {
      observer.observe(child);
    }
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  return { ref, fadeTop, fadeBottom };
}
