import { type RefObject, useEffect, useId } from "react";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const ACCESSIBILITY_QUERY =
  "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)";

function roundedDistance(
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  radius: number,
): number {
  const dx = Math.abs(x) - halfWidth + radius;
  const dy = Math.abs(y) - halfHeight + radius;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
}

function setAttributes(element: SVGElement, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) element.setAttribute(key, value);
}

/**
 * Chromium-only SVG backdrop refraction for the floating sidebar. The CSS
 * blur/specular material remains the fallback on WebKit, unsupported browsers,
 * reduced transparency, increased contrast and forced colors.
 */
export function useSidebarRefraction(scope: RefObject<HTMLElement | null>, distortion = 24): void {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");

  useEffect(() => {
    const root = scope.current;
    const surface = root?.querySelector<HTMLElement>(".sidebar-glass-surface");
    const chromium =
      /Chrome|Chromium|Edg/.test(navigator.userAgent) && !/CriOS/.test(navigator.userAgent);
    if (
      !root ||
      !surface ||
      distortion <= 0 ||
      !chromium ||
      !CSS.supports("backdrop-filter", "url(#lens)")
    ) {
      return;
    }

    const preference = window.matchMedia(ACCESSIBILITY_QUERY);
    const svg = document.createElementNS(SVG_NAMESPACE, "svg");
    const definitions = document.createElementNS(SVG_NAMESPACE, "defs");
    const filterId = `sidebar-optics-${id}`;
    const maskId = `${filterId}-boundary`;
    let frame = 0;
    let signature = "";

    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "sidebar-filter-defs");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.append(definitions);
    root.append(svg);

    const clear = () => {
      signature = "";
      surface.style.removeProperty("--liquid-glass-displacement");
      surface.style.removeProperty("--liquid-glass-lens-mask");
    };

    const build = () => {
      frame = 0;
      const width = surface.offsetWidth;
      const height = surface.offsetHeight;
      if (preference.matches || width === 0 || height === 0) {
        clear();
        return;
      }
      const radius = Math.min(
        Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 26,
        width / 2,
        height / 2,
      );
      const nextSignature = `${width}:${height}:${radius}:${distortion}`;
      if (signature === nextSignature) return;

      const canvas = document.createElement("canvas");
      canvas.width = Math.min(224, Math.ceil(width / 2));
      canvas.height = Math.min(256, Math.ceil(height / 2));
      const context = canvas.getContext("2d");
      if (!context) return;
      const image = context.createImageData(canvas.width, canvas.height);
      const bevel = Math.min(18, height / 4);
      const distance = (x: number, y: number) =>
        roundedDistance(x - width / 2, y - height / 2, width / 2, height / 2, radius);

      for (let row = 0; row < canvas.height; row += 1) {
        for (let column = 0; column < canvas.width; column += 1) {
          const x = ((column + 0.5) * width) / canvas.width;
          const y = ((row + 0.5) * height) / canvas.height;
          const d = distance(x, y);
          const bend = d < 0 ? Math.sin(Math.min(1, -d / bevel) * Math.PI) : 0;
          const dx = distance(x + 1, y) - distance(x - 1, y);
          const dy = distance(x, y + 1) - distance(x, y - 1);
          const length = Math.hypot(dx, dy) || 1;
          const pixel = (row * canvas.width + column) * 4;
          image.data[pixel] = 128 + (dx / length) * bend * 110;
          image.data[pixel + 1] = 128 + (dy / length) * bend * 110;
          image.data[pixel + 2] = 128;
          image.data[pixel + 3] = 255;
        }
      }
      context.putImageData(image, 0, 0);

      definitions.querySelector(`#${filterId}`)?.remove();
      definitions.querySelector(`#${maskId}`)?.remove();
      const filter = document.createElementNS(SVG_NAMESPACE, "filter");
      const lens = document.createElementNS(SVG_NAMESPACE, "feImage");
      const displacement = document.createElementNS(SVG_NAMESPACE, "feDisplacementMap");
      setAttributes(filter, {
        id: filterId,
        x: "0",
        y: "0",
        width: "100%",
        height: "100%",
        "color-interpolation-filters": "sRGB",
      });
      setAttributes(lens, {
        href: canvas.toDataURL(),
        width: "100%",
        height: "100%",
        preserveAspectRatio: "none",
        result: "lens",
      });
      setAttributes(displacement, {
        in: "SourceGraphic",
        in2: "lens",
        scale: String(distortion),
        xChannelSelector: "R",
        yChannelSelector: "G",
      });
      filter.append(lens, displacement);
      definitions.append(filter);

      const mask = document.createElementNS(SVG_NAMESPACE, "mask");
      const shape = document.createElementNS(SVG_NAMESPACE, "rect");
      setAttributes(mask, {
        id: maskId,
        maskUnits: "userSpaceOnUse",
        maskContentUnits: "userSpaceOnUse",
        x: "0",
        y: "0",
        width: String(width),
        height: String(height),
      });
      setAttributes(shape, {
        width: String(width),
        height: String(height),
        rx: String(radius),
        fill: "white",
      });
      mask.append(shape);
      definitions.append(mask);

      surface.style.setProperty("--liquid-glass-displacement", `url(#${filterId})`);
      surface.style.setProperty("--liquid-glass-lens-mask", `url(#${maskId})`);
      signature = nextSignature;
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(build);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(surface);
    preference.addEventListener("change", schedule);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      preference.removeEventListener("change", schedule);
      clear();
      svg.remove();
    };
  }, [scope, id, distortion]);
}
