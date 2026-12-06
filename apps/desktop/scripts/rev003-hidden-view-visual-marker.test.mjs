import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import {
  hiddenViewMarkerBits,
  hiddenViewVisualMarkerLayout,
  renderHiddenViewMarkerTo2D,
} from "../rev003-hidden-view-fixture/marker-renderer.js";
import { decodeHiddenViewVisualMarkerRGBA } from "./validate-rev003-hidden-view-evidence.mjs";

const html = readFileSync(
  new URL("../rev003-hidden-view-fixture/index.html", import.meta.url),
  "utf8",
);

test("hidden-view marker bits contain magic and uint32 big-endian marker", () => {
  const bits = hiddenViewMarkerBits(0xdecafbad);
  expect(bits.slice(0, 16)).toBe(hiddenViewVisualMarkerLayout.magicBits);
  expect(bits.slice(16)).toBe("11011110110010101111101110101101");
  expect(bits).toHaveLength(48);
  expect(() => hiddenViewMarkerBits(0x100000000)).toThrow("uint32");
});

test("fixture renderer output is decodable by the independent evidence validator", () => {
  const layout = hiddenViewVisualMarkerLayout;
  const width = 384;
  const height = 8;
  const frame = Buffer.alloc(width * height * 4, 255);
  const fills = [];
  renderHiddenViewMarkerTo2D(
    {
      set fillStyle(value) {
        this.color = value;
      },
      get fillStyle() {
        return this.color;
      },
      fillRect(x, y, cellWidth, cellHeight) {
        fills.push([this.fillStyle, x, y, cellWidth, cellHeight]);
      },
    },
    0xdecafbad,
  );
  for (const [color, x, y, cellWidth, cellHeight] of fills) {
    const value = color === "#ffffff" ? 255 : 0;
    for (let yy = y; yy < y + cellHeight; yy++) {
      for (let xx = x; xx < x + cellWidth; xx++) {
        const offset = (yy * width + xx) * 4;
        frame[offset] = value;
        frame[offset + 1] = value;
        frame[offset + 2] = value;
        frame[offset + 3] = 255;
      }
    }
  }
  expect(decodeHiddenViewVisualMarkerRGBA(frame, width, height)).toBe(0xdecafbad);
  expect(layout.cellWidth).toBe(8);
});

test("fixture page preserves exact pixel scale and exposes probe-controlled marker functions", () => {
  expect(html).toContain('width="384" height="8"');
  expect(html).toContain("image-rendering: pixelated");
  expect(html).toContain('type="module" src="./marker-renderer.js"');
  expect(html).not.toContain("transform: scale");
  const script = readFileSync(
    new URL("../rev003-hidden-view-fixture/marker-renderer.js", import.meta.url),
    "utf8",
  );
  expect(script).toContain("setHiddenViewFrameMarker");
  expect(script).toContain("hiddenViewMarkerFrameMarker");
});
