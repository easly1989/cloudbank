import { describe, expect, it } from "vitest";

import { squarify } from "./spendingMap";

const area = (t: { w: number; h: number }) => t.w * t.h;

describe("squarify", () => {
  it("gives each value its share of the box, inside it, with no overlap", () => {
    const values = [750, 120, 90, 39, 35, 3];
    const tiles = squarify(values, 600, 220);
    const total = values.reduce((s, v) => s + v, 0);
    tiles.forEach((t, i) => {
      expect(area(t)).toBeCloseTo((values[i] / total) * 600 * 220, 6);
      expect(t.x).toBeGreaterThanOrEqual(-1e-9);
      expect(t.y).toBeGreaterThanOrEqual(-1e-9);
      expect(t.x + t.w).toBeLessThanOrEqual(600 + 1e-6);
      expect(t.y + t.h).toBeLessThanOrEqual(220 + 1e-6);
    });
    for (let a = 0; a < tiles.length; a++)
      for (let b = a + 1; b < tiles.length; b++) {
        const p = tiles[a];
        const q = tiles[b];
        const ox = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
        const oy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
        expect(ox <= 1e-6 || oy <= 1e-6).toBe(true);
      }
  });

  it("fills the box with one value, and draws nothing for none", () => {
    expect(squarify([5], 300, 100)).toEqual([{ x: 0, y: 0, w: 300, h: 100 }]);
    expect(squarify([], 300, 100)).toEqual([]);
    expect(squarify([0, 0], 300, 100).every((t) => t.w === 0)).toBe(true);
  });

  it("keeps tiles near square when it can", () => {
    const tiles = squarify([1, 1, 1, 1], 200, 200);
    for (const t of tiles) expect(t.w / t.h).toBeCloseTo(1, 6);
  });
});
