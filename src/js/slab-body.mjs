// The sinking plate as a solid, for the 3D block: a smooth depth surface across the block, given thickness
// at right angles to its slope, and clipped to the block. Pure geometry; coordinates are km east, north, and up.

/**
 * Fills a grid of depths ((n+1) x (n+1), null where unknown) so the plate is one continuous surface. Gaps between known
 * values are joined along the direction the plate dips; past the edge of the known part the surface is carried on at the
 * plate's average slope, for at most reachCells, and stops at the surface (depth 0, where it rises to the seafloor).
 */
export function fillSlabGrid(grid, reachCells) {
  const size = grid.length;
  const known = [];
  grid.forEach((row, i) => row.forEach((d, j) => d !== null && known.push([i, j, d])));
  if (known.length < 6) return null;
  // Least-squares plane d = a + b*i + c*j, for the average slope.
  const m = known.length;
  const mean = known.reduce((s, k) => [s[0] + k[0] / m, s[1] + k[1] / m, s[2] + k[2] / m], [0, 0, 0]);
  let [sii, sij, sjj, sid, sjd] = [0, 0, 0, 0, 0];
  for (const [i, j, d] of known) {
    const [di, dj, dd] = [i - mean[0], j - mean[1], d - mean[2]];
    sii += di * di;
    sij += di * dj;
    sjj += dj * dj;
    sid += di * dd;
    sjd += dj * dd;
  }
  const det = sii * sjj - sij * sij;
  const [b, c] = Math.abs(det) < 1e-9 ? [sii ? sid / sii : 0, 0] : [(sid * sjj - sjd * sij) / det, (sjd * sii - sid * sij) / det];
  const plane = (i, j) => mean[2] + b * (i - mean[0]) + c * (j - mean[1]);
  const length = Math.hypot(b, c) || 1;
  const [ui, uj] = length < 1e-9 ? [1, 0] : [b / length, c / length];
  const at = (i, j) => (i >= 0 && j >= 0 && i < size && j < size ? grid[i][j] : null);
  /** The nearest known value along the dip line, going either way: { t, d } or null. */
  const along = (i, j, sign) => {
    for (let t = 1; t <= reachCells; t++) {
      const d = at(Math.round(i + sign * t * ui), Math.round(j + sign * t * uj));
      if (d !== null) return { t, d, i: Math.round(i + sign * t * ui), j: Math.round(j + sign * t * uj) };
    }
    return null;
  };
  const out = grid.map((row) => [...row]);
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      if (grid[i][j] !== null) continue;
      const [after, before] = [along(i, j, 1), along(i, j, -1)];
      let value = null;
      if (after && before) value = (before.d * after.t + after.d * before.t) / (before.t + after.t);
      else if (after || before) {
        const q = after ?? before;
        // Carry on at the average slope from the nearest known value.
        value = plane(i, j) + (q.d - plane(q.i, q.j));
      }
      out[i][j] = value === null ? null : Math.max(0, value);
    }
  }
  // Two light passes of smoothing so the stair-steps between contours disappear.
  let smooth = out;
  for (let pass = 0; pass < 2; pass++) {
    smooth = smooth.map((row, i) => row.map((d, j) => {
      if (d === null) return null;
      let [sum, count] = [0, 0];
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const v = smooth[i + di]?.[j + dj];
          if (v !== undefined && v !== null) {
            sum += v;
            count++;
          }
        }
      }
      return sum / count;
    }));
  }
  return smooth;
}

/** Keeps the part of a polygon whose up value is at or above floor (Sutherland-Hodgman against one plane). */
export function clipAbove(points, floor) {
  const out = [];
  points.forEach((p, k) => {
    const q = points[(k + 1) % points.length];
    const [pin, qin] = [p[2] >= floor, q[2] >= floor];
    if (pin) out.push(p);
    if (pin !== qin) {
      const t = (floor - p[2]) / (q[2] - p[2]);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, floor]);
    }
  });
  return out.length >= 3 ? out : null;
}

/**
 * Builds the solid plate from a filled depth grid: { faces: [{ points, kind }] } with kind 'top', 'bottom', 'side' or
 * 'cap'. The grid spans -half..half in both directions; the plate is `thick` km thick, measured at right angles to its
 * top; nothing is kept below -floor, and where the floor slices through the plate a cap is added.
 */
export function slabSolid(grid, half, thick, floor) {
  const n = grid.length - 1;
  const step = (2 * half) / n;
  const d = (i, j) => grid[Math.max(0, Math.min(n, i))][Math.max(0, Math.min(n, j))];
  const top = (i, j) => [-half + i * step, -half + j * step, -d(i, j)];
  const clampBox = (v) => Math.max(-half, Math.min(half, v));
  const bottom = (i, j) => {
    // Normal of the top surface: it points up and away from the slope.
    const gx = (d(i + 1, j) - d(i - 1, j)) / (step * (i === 0 || i === n ? 1 : 2));
    const gy = (d(i, j + 1) - d(i, j - 1)) / (step * (j === 0 || j === n ? 1 : 2));
    const len = Math.hypot(gx, gy, 1);
    const [e, nn, z] = top(i, j);
    return [clampBox(e - (thick * gx) / len), clampBox(nn - (thick * gy) / len), z - thick / len];
  };
  const has = (i, j) => i >= 0 && j >= 0 && i < n && j < n && [grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]].every((v) => v !== null);
  const faces = [];
  const add = (points, kind) => {
    const clipped = clipAbove(points, -floor);
    if (clipped) faces.push({ points: clipped, kind });
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!has(i, j)) continue;
      const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const t = corners.map(([a, b]) => top(a, b));
      const bt = corners.map(([a, b]) => bottom(a, b));
      add(t, 'top');
      add([...bt].reverse(), 'bottom');
      // Sides only where the plate ends or the block's wall cuts through it.
      [[[0, -1], 0, 1], [[1, 0], 1, 2], [[0, 1], 2, 3], [[-1, 0], 3, 0]].forEach(([[di, dj], a, b]) => {
        if (!has(i + di, j + dj)) add([t[a], t[b], bt[b], bt[a]], 'side');
      });
      // Where the floor slices through this piece, a cap closes it.
      const edges = [];
      for (let k = 0; k < 4; k++) {
        edges.push([t[k], t[(k + 1) % 4]], [bt[k], bt[(k + 1) % 4]], [t[k], bt[k]]);
      }
      const cut = edges.flatMap(([p, q]) => {
        if ((p[2] >= -floor) === (q[2] >= -floor)) return [];
        const u = (-floor - p[2]) / (q[2] - p[2]);
        return [[p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, -floor]];
      });
      if (cut.length >= 3) {
        const mid = cut.reduce((s, p) => [s[0] + p[0] / cut.length, s[1] + p[1] / cut.length], [0, 0]);
        cut.sort((p, q) => Math.atan2(p[1] - mid[1], p[0] - mid[0]) - Math.atan2(q[1] - mid[1], q[0] - mid[0]));
        faces.push({ points: cut, kind: 'cap' });
      }
    }
  }
  return { faces, depthAt: (e, nn) => d(Math.round((e + half) / step), Math.round((nn + half) / step)) };
}

/** Depth axis ticks that land on round numbers: 0, 50, 100... km, or round miles when the unit is miles. */
export function depthTicks(depthKm, unit) {
  const perUnit = unit === 'mi' ? 1.609344 : 1;
  const top = depthKm / perUnit;
  const step = [5, 10, 25, 50, 100].find((s) => top / s <= 6) ?? 100;
  const ticks = [];
  for (let v = step; v <= top + 1e-9; v += step) ticks.push(v);
  return ticks;
}
