import { describe, expect, it, vi } from "vitest";
import { createLandscape, horizonGeometry } from "./landscape";

function context() {
  const gradient = { addColorStop: vi.fn() };
  return {
    canvas: {},
    setTransform: vi.fn(),
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    fillRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
  };
}
describe("Horizonte landscape", () => {
  it("keeps the sun clear of the heading and inside the window", () => {
    expect(horizonGeometry(1440, 900, false)).toEqual({ u: 970, v: 900 * 0.348, r: 900 * 0.184 });
    expect(horizonGeometry(1440, 900, true).u).toBe(1064);
    for (const [w, h] of [
      [640, 480],
      [920, 700],
      [1440, 900],
      [3840, 2160],
    ] as const) {
      const { u, v, r } = horizonGeometry(w, h, true);
      expect(u - r).toBeGreaterThan(w / 2);
      expect(u + r).toBeLessThan(w);
      expect(v - r).toBeGreaterThan(0);
    }
  });
  it.each(["light", "dark"] as const)("reuses the %s sky when moving the glyphs", (theme) => {
    const output = context(),
      sky = context();
    const landscape = createLandscape(
      output as unknown as CanvasRenderingContext2D,
      sky as unknown as CanvasRenderingContext2D,
      360,
      240,
      1,
      theme,
      false,
      9,
    );
    expect(sky.arc).toHaveBeenCalledTimes(3);
    landscape.draw(0, [], []);
    const first = output.fillText.mock.calls;
    expect(first.length).toBeGreaterThan(0);
    output.fillText.mockClear();
    landscape.draw(2, [], [{ x: 0, y: 0, age: 0.1 }]);
    expect(output.fillText.mock.calls).not.toEqual(first);
    expect(output.drawImage).toHaveBeenCalledTimes(2);
    expect(sky.arc).toHaveBeenCalledTimes(3);
  });
});
