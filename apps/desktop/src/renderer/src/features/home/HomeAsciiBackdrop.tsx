// Adapted from Gradient ASCII by David Haz (MIT + Commons Clause); see THIRD_PARTY_NOTICES.md.
/*
 * Canvas renderer for the home backdrop (model in asciiField.ts): a soft
 * colour wash drawn at one pixel per cell and upscaled, plus one glyph sprite
 * per lit cell. Capped at 30 fps and stopped while inactive, hidden or off
 * screen. Reduced motion draws one still frame with no flicker, drift or
 * pointer scramble. Without a 2D canvas the stage keeps a static CSS glow.
 */
import { useEffect, useRef } from "react";
import {
  buildColorRamp,
  DEFAULT_HORIZON,
  glyphIndex,
  HOME_ASCII_GLYPHS,
  HOME_ASCII_PALETTES,
  type HomeAsciiTheme,
  hash2,
  horizonLight,
  LIGHT_CUTOFF,
  type Rgb,
  RIPPLE_LIFE,
  type Ripple,
  rippleStrength,
  scrambledGlyph,
  smoothstep,
  type TrailPoint,
  trailStrength,
} from "./asciiField";

export type HomeAsciiBackdropProps = {
  /** The home route is on screen; false releases the canvas loop. */
  active: boolean;
  theme: HomeAsciiTheme;
  reducedMotion: boolean;
  /** Height of a character cell in CSS px. */
  cellSize?: number;
  /** Drift speed; 0 holds the light still. */
  speed?: number;
};

const FRAME_MS = 1000 / 30;
const INTRO_SECONDS = 2.4;
const TRAIL_LIFE = 0.7;
const TRAIL_STEP = 0.012;
const MAX_TRAIL = 24;
const MAX_RIPPLES = 4;
const SCRAMBLE_RADIUS = 0.1;
const TONES = 12;
const CELL_ASPECT = 0.6;
const DENSITY = 0.8;
const FLICKER = 0.25;
const FALLBACK_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, "Cascadia Mono", monospace';

const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;

export function HomeAsciiBackdrop({
  active,
  theme,
  reducedMotion,
  cellSize = 18,
  speed = 1,
}: HomeAsciiBackdropProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!active || !container || !canvas) return undefined;
    const ctx = canvas.getContext("2d");
    const field = document.createElement("canvas");
    const fieldCtx = field.getContext("2d");
    const atlas = document.createElement("canvas");
    const atlasCtx = atlas.getContext("2d");
    if (!ctx || !fieldCtx || !atlasCtx) {
      container.dataset.renderer = "fallback";
      return undefined;
    }
    container.dataset.renderer = "canvas";

    const still = reducedMotion;
    const palette = HOME_ASCII_PALETTES[theme];
    const washRamp = buildColorRamp(palette.wash, TONES);
    const inkRamp = buildColorRamp(palette.ink, TONES);
    const glyphs = [...HOME_ASCII_GLYPHS];
    const font =
      getComputedStyle(container).getPropertyValue("--font-mono").trim() || FALLBACK_FONT;
    const trail: TrailPoint[] = [];
    const ripples: Ripple[] = [];
    let width = 1;
    let height = 1;
    let ratio = 1;
    let cols = 0;
    let rows = 0;
    let cellW = 0;
    let cellH = 0;
    let offsetX = 0;
    let offsetY = 0;
    let spriteW = 1;
    let spriteH = 1;
    let image: ImageData | null = null;
    let time = 0;
    let glyphTime = 0;
    let intro = still ? 1 : 0;
    let last = 0;
    let raf = 0;
    let visible = true;
    let disposed = false;

    const buildAtlas = () => {
      spriteW = Math.max(1, Math.ceil(cellW * ratio));
      spriteH = Math.max(1, Math.ceil(cellH * ratio));
      atlas.width = spriteW * glyphs.length;
      atlas.height = spriteH * TONES;
      atlasCtx.clearRect(0, 0, atlas.width, atlas.height);
      atlasCtx.font = `400 ${Math.round(spriteH * 0.78)}px ${font}`;
      atlasCtx.textAlign = "center";
      atlasCtx.textBaseline = "middle";
      inkRamp.forEach((color, tone) => {
        atlasCtx.fillStyle = css(color);
        glyphs.forEach((glyph, index) => {
          atlasCtx.fillText(glyph, index * spriteW + spriteW / 2, tone * spriteH + spriteH / 2 + 1);
        });
      });
    };

    const draw = () => {
      if (!image) return;
      const aspect = width / height;
      const params = { ...DEFAULT_HORIZON, aspect, time, intro };
      const data = image.data;
      const lights = new Float32Array(cols * rows);
      for (let row = 0; row < rows; row++) {
        const v = 1 - (offsetY + (row + 0.5) * cellH) / height;
        for (let col = 0; col < cols; col++) {
          const u = (offsetX + (col + 0.5) * cellW) / width;
          const value = horizonLight(u, v, params);
          const i = row * cols + col;
          lights[i] = value;
          const tone = washRamp[Math.round(value * (TONES - 1))] as Rgb;
          data[i * 4] = tone[0];
          data[i * 4 + 1] = tone[1];
          data[i * 4 + 2] = tone[2];
          data[i * 4 + 3] =
            value < LIGHT_CUTOFF ? 0 : Math.round(255 * value * palette.washOpacity);
        }
      }
      fieldCtx.putImageData(image, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        field,
        offsetX * ratio,
        offsetY * ratio,
        cols * cellW * ratio,
        rows * cellH * ratio,
      );

      const tick = Math.floor(glyphTime * 8);
      const frame = Math.floor(glyphTime * 20);
      const scrambling = trail.length > 0 || ripples.length > 0;
      const options = {
        count: glyphs.length,
        density: DENSITY,
        flicker: still ? 0 : FLICKER,
        seed: 0,
      };
      for (let row = 0; row < rows; row++) {
        const y = 0.5 - (offsetY + (row + 0.5) * cellH) / height;
        for (let col = 0; col < cols; col++) {
          const value = lights[row * cols + col] as number;
          if (value < LIGHT_CUTOFF) continue;
          let index = glyphIndex(value, col, row, tick, options);
          if (scrambling) {
            const x = ((offsetX + (col + 0.5) * cellW) / width - 0.5) * aspect;
            const strength = Math.max(
              trailStrength(x, y, trail, SCRAMBLE_RADIUS),
              rippleStrength(x, y, ripples),
            );
            if (strength > 0.02 && hash2(col, row, frame) < strength * 1.25) {
              index = scrambledGlyph(col, row, frame, glyphs.length);
            }
          }
          if (index < 0) continue;
          const tone = Math.round(value * (TONES - 1));
          ctx.globalAlpha =
            palette.glyphOpacity *
            (0.55 + 0.45 * hash2(col, row, 3)) *
            smoothstep(LIGHT_CUTOFF, 0.14, value);
          ctx.drawImage(
            atlas,
            index * spriteW,
            tone * spriteH,
            spriteW,
            spriteH,
            Math.round((offsetX + col * cellW) * ratio),
            Math.round((offsetY + row * cellH) * ratio),
            spriteW,
            spriteH,
          );
        }
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      width = Math.max(1, container.clientWidth);
      height = Math.max(1, container.clientHeight);
      ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      cellH = Math.max(8, cellSize);
      cellW = cellH * CELL_ASPECT;
      cols = Math.ceil(width / cellW);
      rows = Math.ceil(height / cellH);
      offsetX = (width - cols * cellW) / 2;
      offsetY = (height - rows * cellH) / 2;
      field.width = cols;
      field.height = rows;
      image = fieldCtx.createImageData(cols, rows);
      buildAtlas();
      draw();
      wake();
    };

    const tick = (now: number) => {
      raf = 0;
      if (disposed || !visible || document.hidden) return;
      if (last && now - last < FRAME_MS - 1) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 30;
      last = now;
      time += dt * speed * 0.5;
      glyphTime += dt * Math.max(speed, 0.15);
      intro = Math.min(1, intro + dt / INTRO_SECONDS);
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

    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
      intersection?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVisibility);
      atlas.width = 0;
      field.width = 0;
      delete container.dataset.renderer;
    };
  }, [active, theme, reducedMotion, cellSize, speed]);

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
