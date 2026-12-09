// Base of the crust from CRUST1.0 (Laske and others), one value per degree: { w: 360, h: 180, v: [tenths of a km] }.
// Rows run from 89.5 degrees north southward, columns from -179.5 degrees eastward.

/** Used where the data is missing. */
export const DEFAULT_CRUST_KM = 30;

/** Depth of the base of the crust below a place, in km, blended between the four nearest grid points. */
export function crustDepthAt(crust, lat, lon) {
  if (!crust?.v?.length) return DEFAULT_CRUST_KM;
  const { w, h, v } = crust;
  const x = (((lon + 179.5) % w) + w) % w;
  const y = Math.max(0, Math.min(h - 1, 89.5 - lat));
  const [x0, y0] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - x0, y - y0];
  const at = (cx, cy) => v[Math.min(h - 1, cy) * w + (cx % w)] / 10;
  const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  const depth = top * (1 - fy) + bottom * fy;
  return Number.isFinite(depth) && depth > 3 ? depth : DEFAULT_CRUST_KM;
}
