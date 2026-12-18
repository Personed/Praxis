// Pointer effects use the existing Gradient ASCII model (see THIRD_PARTY_NOTICES.md).
import { useEffect, useRef } from "react";
import { type HomeAsciiTheme, RIPPLE_LIFE, type Ripple, type TrailPoint } from "./asciiField";
import { createLandscape } from "./landscape";

export type HomeAsciiBackdropProps = {
  /** The home route is on screen; false releases the canvas loop. */
  active: boolean;
  sidebarOpen?: boolean;
  theme: HomeAsciiTheme;
  reducedMotion: boolean;
  /** Height of a character cell in CSS px. */
  cellSize?: number;
  /** Drift speed; 0 holds the light still. */
  speed?: number;
};

const FRAME_MS = 1000 / 24;
const TRAIL_LIFE = 0.7;
const TRAIL_STEP = 0.012;
const MAX_TRAIL = 24;
const MAX_RIPPLES = 4;
export function HomeAsciiBackdrop({
  active,
  sidebarOpen = false,
  theme,
  reducedMotion,
  cellSize = 9,
  speed = 1,
}: HomeAsciiBackdropProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!active || !container || !canvas) return undefined;
    const ctx = canvas.getContext("2d");
    const sky = document.createElement("canvas");
    const skyContext = sky.getContext("2d");
    if (!ctx || !skyContext) {
      container.dataset.renderer = "fallback";
      return undefined;
    }
    container.dataset.renderer = "canvas";
    const still = reducedMotion;
    const trail: TrailPoint[] = [];
    const ripples: Ripple[] = [];
    let time = 0;
    let last = 0;
    let raf = 0;
    let visible = true;
    let disposed = false;
    let landscape: ReturnType<typeof createLandscape> | undefined;
    const draw = () => landscape?.draw(time, trail, ripples);

    const resize = () => {
      if (disposed) return;
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      // Cap the raster budget on retina and ultrawide displays.
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(6_000_000 / (width * height)),
      );
      const w = Math.round(width * ratio),
        h = Math.round(height * ratio);
      if (landscape && canvas.width === w && canvas.height === h) return;
      canvas.width = w;
      canvas.height = h;
      sky.width = w;
      sky.height = h;
      landscape = createLandscape(
        ctx,
        skyContext,
        width,
        height,
        ratio,
        theme,
        sidebarOpen,
        cellSize,
      );
      draw();
      wake();
    };

    const tick = (now: number) => {
      raf = 0;
      if (disposed || !visible || document.hidden) return;
      const cadence = trail.length || ripples.length ? FRAME_MS : 2 * FRAME_MS;
      if (last && now - last < cadence - 1) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 30;
      last = now;
      time += dt * speed;
      for (const point of trail) point.life -= dt / TRAIL_LIFE;
      while (trail.length && (trail[trail.length - 1] as TrailPoint).life <= 0) trail.pop();
      for (const ripple of ripples) ripple.age += dt;
      while (ripples.length && (ripples[ripples.length - 1] as Ripple).age >= RIPPLE_LIFE) {
        ripples.pop();
      }
      draw();
      raf = requestAnimationFrame(tick);
    };

    function wake() {
      if (still || raf || disposed || !visible || document.hidden) return;
      raf = requestAnimationFrame(tick);
    }

    const locate = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const u = (event.clientX - rect.left) / Math.max(1, rect.width);
      const v = (event.clientY - rect.top) / Math.max(1, rect.height);
      if (u < 0 || u > 1 || v < 0 || v > 1) return null;
      return { x: (u - 0.5) * (rect.width / Math.max(1, rect.height)), y: 0.5 - v };
    };
    const onPointerMove = (event: PointerEvent) => {
      const point = locate(event);
      if (!point) return;
      const head = trail[0];
      if (head && Math.hypot(point.x - head.x, point.y - head.y) < TRAIL_STEP) return;
      trail.unshift({ ...point, life: 1 });
      trail.length = Math.min(trail.length, MAX_TRAIL);
    };
    const onPointerDown = (event: PointerEvent) => {
      const point = locate(event);
      if (!point) return;
      ripples.unshift({ ...point, age: 0 });
      ripples.length = Math.min(ripples.length, MAX_RIPPLES);
    };
    const onVisibility = () => {
      last = 0;
      wake();
    };

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    resizeObserver?.observe(container);
    const intersection =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            visible = entries.some((entry) => entry.isIntersecting);
            last = 0;
            wake();
          });
    intersection?.observe(container);
    if (!still) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      container.addEventListener("pointerdown", onPointerDown, { passive: true });
    }
    document.addEventListener("visibilitychange", onVisibility);
    resize();
    if (document.fonts?.load)
      void document.fonts.load('500 10px "JetBrains Mono Variable"').then(
        () => {
          if (!disposed) draw();
        },
        () => {
          /* Use the system monospace fallback. */
        },
      );
    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
      intersection?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVisibility);
      sky.width = 0;
      canvas.width = 0;
      landscape = undefined;
      delete container.dataset.renderer;
    };
  }, [active, theme, reducedMotion, cellSize, speed, sidebarOpen]);

  return (
    <div
      aria-hidden="true"
      className="home-ascii-backdrop"
      data-motion={reducedMotion ? "still" : "animated"}
      data-testid="home-ascii-backdrop"
      data-theme-tone={theme}
      ref={containerRef}
    >
      <canvas className="home-ascii-canvas" ref={canvasRef} />
    </div>
  );
}
