import { HORIZONTE } from "../../../../shared/color-palette";
import {
  type HomeAsciiTheme,
  hash2,
  type Ripple,
  rippleStrength,
  scrambledGlyph,
  type TrailPoint,
  trailStrength,
} from "./asciiField";

// Position the sun clear of the title. The drawer shifts the composition toward the free space.
export function horizonGeometry(w: number, h: number, open: boolean) {
  return {
    u: Math.min(w * 0.78, w / 2 + Math.max(open ? 344 : 250, w * 0.16)),
    v: h * 0.348,
    r: Math.min(w * 0.126, h * 0.184),
  };
}

// Rebuild the sky, grain and gradients only when the viewport or the theme changes.
export function createLandscape(
  ctx: CanvasRenderingContext2D,
  sky: CanvasRenderingContext2D,
  w: number,
  h: number,
  ratio: number,
  theme: HomeAsciiTheme,
  open: boolean,
  cellSize: number,
) {
  const { u, v, r } = horizonGeometry(w, h, open),
    light = theme === "light",
    bg = HORIZONTE[theme].canvas;
  const { sin, cos, PI: pi } = Math;
  sky.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const rand = (a: number, b = 1) => {
    const f = sin(a * 127.1 + b * 627.1) * 43758.54;
    return f - Math.floor(f);
  };
  const glow = (x: number, y: number, R: number, col: [string, string, string]) => {
    const g = sky.createRadialGradient(x, y, 0, x, y, R);
    g.addColorStop(0, col[0]);
    g.addColorStop(0.54, col[1]);
    g.addColorStop(1, col[2]);
    sky.fillStyle = g;
    sky.fillRect(0, 0, w, h);
  };
  sky.fillStyle = bg;
  sky.fillRect(0, 0, w, h);
  glow(
    u,
    v,
    r * 3.65,
    light ? ["#ffd3b7", "#ffe1cb80", "#ffe5d000"] : ["#773324", "#461e1670", "#37253300"],
  );
  sky.fillStyle = light ? "#824936" : "#f3d3b5";
  for (let i = 1; i <= 900; i++) {
    const x = rand(i, 88) * w,
      y = rand(i, 7) * h * 0.58;
    sky.globalAlpha = (0.075 + rand(i, 3) * 0.42) * (light ? 0.55 : 1);
    sky.fillRect(x, y, rand(i, 48) * 1.2 + 0.32, 1.1);
  }
  sky.globalAlpha = 1;
  sky.save();
  sky.strokeStyle = light ? "#cc623433" : "#ffb1892d";
  sky.lineWidth = 0.7;
  for (const a of [1.12, 1.53]) {
    sky.beginPath();
    sky.arc(u, v, r * a, 0, 2 * pi);
    sky.stroke();
  }
  sky.restore();
  const gradient = sky.createLinearGradient(0, v - r, 0, v + 0.86 * r);
  gradient.addColorStop(0, "#ffd394");
  gradient.addColorStop(0.38, "#ff884b");
  gradient.addColorStop(0.84, "#ff4d27");
  gradient.addColorStop(1, "#e43d25");
  sky.save();
  sky.beginPath();
  sky.arc(u, v, r, 0, 2 * pi);
  sky.clip();
  sky.fillStyle = gradient;
  sky.fillRect(u - r, v - r, 2 * r, 2 * r);
  sky.fillStyle = light ? "#fff6e8" : "#421115";
  for (let k = -r; k < r; k += 3.8) {
    sky.globalAlpha = 0.06 + 0.28 * ((k + r) / (2 * r));
    sky.fillRect(u - r, v + k, r * 2, 0.41 + 2.24 * ((k + r) / (2 * r)) ** 3);
  }
  for (let i = 0; i < 35000; i++) {
    sky.globalAlpha = rand(i, 5) * 0.18;
    sky.fillRect(u - r + rand(i, 23) * r * 2, v - r + rand(i, 42) * r * 2, 0.72, 0.74);
  }
  sky.restore();
  const plus = (x: number, y: number, w: number) => {
    sky.strokeStyle = light ? "#a54e27" : "#ffc296";
    sky.lineWidth = 1.2;
    sky.beginPath();
    sky.moveTo(x - w, y);
    sky.lineTo(x + w, y);
    sky.moveTo(x, y - w);
    sky.lineTo(x, y + w);
    sky.stroke();
  };
  plus(u - r * 1.3, v - r * 0.81, 4);
  plus(u + r * 1.12, v - 1, 3);
  plus(u + 1.42 * r, v - 0.55 * r, 4.6);

  const fade = (x: number, y: number, stops: [number, number][]) => {
    const g = ctx.createLinearGradient(0, 0, x, y);
    for (const [offset, opacity] of stops)
      g.addColorStop(
        offset,
        bg +
          Math.round(255 * opacity)
            .toString(16)
            .padStart(2, "0"),
      );
    return g;
  };
  const sideFade = fade(w, 0, [
    [0, 0.6],
    [0.21, 0.91],
    [0.38, 0.98],
    [0.47, 0.83],
    [0.6, 0.04],
    [0.76, 0],
    [1, 0.28],
  ]);
  const bottomFade = fade(0, h, [
    [0, 0.32],
    [0.16, 0],
    [0.38, 0],
    [0.5, 0.48],
    [0.63, 0.99],
    [0.72, 1],
  ]);
  return {
    draw(t: number, trail: readonly TrailPoint[], ripples: readonly Ripple[]) {
      const frame = Math.floor(t * 20);
      ctx.drawImage(sky.canvas, 0, 0, w, h);
      const glyphs = [".", ":", "-", "+", "*", "x", "%", "#"];
      const step = Math.max(8, cellSize);
      const size = (step * 7.6) / 9;
      ctx.font = `500 ${step + 1}px "JetBrains Mono Variable", monospace`;
      ctx.textAlign = "center";
      for (let layer = 0; layer < 4; layer++) {
        const edge = (x: number) => {
          const p = (x - u) / r;
          return (
            v +
            r *
              (0.1 +
                0.236 * layer +
                0.17 * sin(p * 2.5 + layer * 1.38 + t * 0.15) +
                0.11 * cos(p * 4.8 + layer * 2.3 + t * 0.28) +
                0.055 * sin(p * 9.1 + layer * 1.4) +
                0.021 * cos(p * 20.8) +
                0.012 * sin(p * 35.2) -
                0.31 * Math.max(p - 0.2, 0) +
                0.03 * p)
          );
        };
        const fg =
          (light
            ? ["#fcab7d", "#dd683c", "#b94b29", "#884027"]
            : ["#ffba7d", "#ff884d", "#f66536", "#ec5734"])[layer] ?? bg;
        const back =
          (light
            ? ["#ffe5d0", "#ffefdd", "#fff3e7", "#fbfbfc"]
            : ["#a33e24", "#702920", "#3b1d1a", "#131216"])[layer] ?? bg;
        ctx.fillStyle = back;
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w + 2; x += 2) ctx.lineTo(x, edge(x));
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = fg;
        for (let x = 0; x < w; x += size) {
          const y0 = edge(x);
          for (let y = 0; y < r * 1.8; y += step) {
            const z = y / (r * 1.3);
            const y1 = Math.floor((y0 + y) / step) * step + step - 1;
            const a = (0.25 + 0.65 * rand(x, y + layer)) * Math.max(0, 1 - z) ** 1.52;
            if (a < 0.08) continue;
            ctx.globalAlpha = a;
            let index = Math.min(glyphs.length - 1, Math.floor((1 - z) * 6.2 + rand(x, y) * 3 - 1));
            if (trail.length || ripples.length) {
              const px = (x - w / 2) / h,
                py = 0.5 - y1 / h;
              const strength = Math.max(
                trailStrength(px, py, trail, 0.1),
                rippleStrength(px, py, ripples),
              );
              if (strength > 0.02 && hash2(x, y1, frame) < strength * 1.25) {
                index = scrambledGlyph(x, y1, frame, glyphs.length);
              }
            }
            ctx.fillText(glyphs[index] ?? ".", x, y1);
          }
        }
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = sideFade;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = bottomFade;
      ctx.fillRect(0, 0, w, h);
    },
  };
}
