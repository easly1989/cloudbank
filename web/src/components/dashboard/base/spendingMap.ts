/** A tile of the spending map, in the box's own units. */
export interface Tile {
  x: number;
  y: number;
  w: number;
  h: number;
}

// The worst width-to-height ratio of a strip of areas laid along a side.
function worst(areas: readonly number[], side: number): number {
  const sum = areas.reduce((s, a) => s + a, 0);
  const max = Math.max(...areas);
  const min = Math.min(...areas);
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
}

/**
 * The spending map's tiles (#902): a w × h box cut into one rectangle per
 * value, each with the value's share of the area, as close to square as the
 * strips allow (squarified treemap). Values come largest first; a value of 0
 * or less gets no area.
 */
export function squarify(values: readonly number[], w: number, h: number): Tile[] {
  const total = values.reduce((s, v) => s + Math.max(v, 0), 0);
  const out: Tile[] = values.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  if (total <= 0 || w <= 0 || h <= 0) return out;
  const areas = values.map((v) => (Math.max(v, 0) * w * h) / total);
  let x = 0;
  let y = 0;
  let cw = w;
  let ch = h;
  let i = 0;
  while (i < areas.length && areas[i] > 0) {
    const side = Math.min(cw, ch);
    const strip = [areas[i]];
    let j = i + 1;
    while (
      j < areas.length &&
      areas[j] > 0 &&
      worst([...strip, areas[j]], side) <= worst(strip, side)
    )
      strip.push(areas[j++]);
    const sum = strip.reduce((s, a) => s + a, 0);
    if (cw >= ch) {
      // A column down the left of what is left.
      const colW = sum / ch;
      let yy = y;
      for (let k = i; k < j; k++) {
        const hh = areas[k] / colW;
        out[k] = { x, y: yy, w: colW, h: hh };
        yy += hh;
      }
      x += colW;
      cw -= colW;
    } else {
      // A row across the top of what is left.
      const rowH = sum / cw;
      let xx = x;
      for (let k = i; k < j; k++) {
        const ww = areas[k] / rowH;
        out[k] = { x: xx, y, w: ww, h: rowH };
        xx += ww;
      }
      y += rowH;
      ch -= rowH;
    }
    i = j;
  }
  return out;
}
