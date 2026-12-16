// How the ground moves: which way each side of a fault goes, how big a quake's slip is drawn, and where hard rock
// gives way to soft. Pure functions, so they can be tested.

/** Km drawn for a magnitude 5 quake. Slip is enlarged so it can be seen; the picture says so. */
export const SLIP_K_KM = 16;

/** The slip drawn for a quake: k * 10^(0.5 * (M - 5)), in km. */
export const enlargedSlip = (mag, k = SLIP_K_KM) => k * 10 ** (0.5 * (mag - 5));

/** Which kinds of movement a slip type includes. */
export function slipSenses(slipType) {
  const t = String(slipType ?? '').toLowerCase();
  return {
    normal: /normal|spreading/.test(t),
    reverse: /reverse|thrust/.test(t),
    dextral: /dextral/.test(t),
    sinistral: /sinistral/.test(t),
  };
}

/**
 * Arrows for the two sides of a fault, as [along, across, up] each of -1, 0 or 1. Along runs in the strike direction;
 * across points to the right of it; the hanging side is the one the fault dips toward (it drops on a normal fault and
 * rises on a reverse one). Dextral: the far side moves right, so the right-hand side goes back along the strike and the
 * left-hand side forward. Combinations add up.
 */
export function arrowSets(slipType, hanging = 'right') {
  const { normal, reverse, dextral, sinistral } = slipSenses(slipType);
  const sides = { left: [0, 0, 0], right: [0, 0, 0] };
  if (normal !== reverse) {
    // Pulled apart, or pushed together.
    const apart = normal ? 1 : -1;
    sides.left[1] = -apart;
    sides.right[1] = apart;
    sides[hanging][2] = normal ? -1 : 1;
  }
  if (dextral !== sinistral) {
    const sign = dextral ? 1 : -1;
    sides.right[0] = -sign;
    sides.left[0] = sign;
  }
  return sides;
}

/** True when the slip type is only known to be sideways, not which way. */
export const lateralUnknown = (slipType) => /strike-slip|transform/i.test(String(slipType ?? '')) && !/dextral|sinistral/i.test(String(slipType ?? ''));

/** How far each side moves, as [along, across, up] in km, for a total slip: each side takes half. */
export function sideOffsets(slipType, total, hanging = 'right') {
  const sets = arrowSets(slipType, hanging);
  const scale = (v) => v.map((c) => (c * total) / 2);
  return { left: scale(sets.left), right: scale(sets.right) };
}

/** Depth where hard rock gives way to soft: 15 km, deeper if quakes near the fault go deeper. Always above the base of the crust. */
export function rockBoundaryKm(depths, crustBase, usual = 15) {
  const list = depths.filter((d) => Number.isFinite(d)).sort((a, b) => a - b);
  let boundary = usual;
  if (list.length >= 5) {
    const p90 = list[Math.min(list.length - 1, Math.floor(0.9 * list.length))];
    if (p90 > usual) boundary = Math.ceil(p90 / 5) * 5;
  }
  return Math.max(3, Math.min(boundary, crustBase - 5));
}

/** Plates that cover at least this share of the cells, biggest first. A sliver is not worth a label. */
export function majorPlates(cells, minShare = 0.1) {
  const counts = new Map();
  for (const name of cells) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].filter(([, n]) => n / cells.length >= minShare).sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

// ---------------------------------------------------------------------------------------------------------------------
// The selected fault as a plane, and what happens to it when a quake hits.
// Points and vectors are [east, north, up] in km. Strike and dip follow the right-hand rule: the fault dips toward the
// right of the strike direction. The hanging wall is the rock above the plane (on the dip side).
// ---------------------------------------------------------------------------------------------------------------------

const RAD = Math.PI / 180;
const COMPASS = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm360 = (a) => ((a % 360) + 360) % 360;
const gap = (a, b) => Math.abs(((norm360(a) - norm360(b) + 540) % 360) - 180);

/** A compass point such as "NE", or a number of degrees, as an azimuth; null if it is neither. */
export function azimuthOf(value) {
  if (Number.isFinite(value)) return norm360(value);
  const key = String(value ?? '').trim().toUpperCase();
  return key in COMPASS ? COMPASS[key] : null;
}

/** Rake in degrees (0 sinistral, 90 reverse, 180 dextral, -90 normal; mixes in between), or null when the movement is not recorded. */
export function rakeOf(slipType) {
  const { normal, reverse, dextral, sinistral } = slipSenses(slipType);
  const along = (sinistral ? 1 : 0) - (dextral ? 1 : 0);
  const up = (reverse ? 1 : 0) - (normal ? 1 : 0);
  if (!along && !up) return null;
  return Math.round(Math.atan2(up, along) / RAD);
}

/**
 * The fault as a plane through an origin. dipDirection (a compass point or degrees) is optional; when it is on the
 * left of the strike the strike is turned round so the right-hand rule holds.
 */
export function faultPlane({ origin = [0, 0, 0], strike, dip, dipDirection = null }) {
  let s = norm360(strike);
  const dd = azimuthOf(dipDirection);
  if (dd !== null && gap(dd, s - 90) < gap(dd, s + 90)) s = norm360(s + 180);
  const dipAz = norm360(s + 90);
  const dh = [Math.sin(dipAz * RAD), Math.cos(dipAz * RAD)];
  const sin = Math.sin(dip * RAD);
  const cos = Math.cos(dip * RAD);
  return {
    origin, strike: s, dip, dipAzimuth: dipAz,
    along: [Math.sin(s * RAD), Math.cos(s * RAD), 0],
    downDip: [dh[0] * cos, dh[1] * cos, -sin],
    normal: [dh[0] * sin, dh[1] * sin, cos], // toward the hanging wall
  };
}

/** Km from a point to the plane: positive on the hanging-wall side, negative on the footwall side. */
export const signedDistance = (plane, point) => dot(add(point, plane.origin, -1), plane.normal);

/**
 * The slip of each side as a unit vector: the hanging wall along +slip, the footwall along -slip. Returns null when
 * the rake is unknown. Reverse: the hanging wall goes up the dip. Normal: down it. Dextral: the far side goes right.
 */
export function slipVector(strike, dip, rake, dipDirection = null) {
  if (!Number.isFinite(rake) || !Number.isFinite(dip) || !Number.isFinite(strike)) return null;
  const plane = faultPlane({ strike, dip, dipDirection });
  const upDip = [-plane.downDip[0], -plane.downDip[1], -plane.downDip[2]];
  const r = rake * RAD;
  const hanging = [0, 1, 2].map((i) => Math.cos(r) * plane.along[i] + Math.sin(r) * upDip[i]).map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
  return { hanging, footwall: hanging.map((v) => (v === 0 ? 0 : -v)), plane };
}

/**
 * The three parts of a fault along its dip, in km of depth: the locked part from the upper to the lower depth the
 * quakes reach, then the sliding part down to the base of the crust. A blind fault does not reach the surface.
 */
export function faultParts(upper, lower, crustBase, usualLocked = 15) {
  const top = Number.isFinite(upper) && upper > 0 ? upper : 0;
  const estimated = !Number.isFinite(lower) || lower <= top;
  const locked = Math.min(estimated ? Math.max(usualLocked, top + 1) : lower, crustBase);
  return { blind: top > 0.01, lockedFrom: top, lockedTo: locked, slidingTo: Math.max(crustBase, locked), estimated };
}

/** Clip a polygon by the plane (Sutherland-Hodgman). Each piece may be empty. */
export function clipPolygon(points, plane) {
  const side = points.map((p) => signedDistance(plane, p));
  const piece = (sign) => {
    const out = [];
    points.forEach((p, i) => {
      const j = (i + 1) % points.length;
      const [a, b, da, db] = [p, points[j], side[i] * sign, side[j] * sign];
      if (da >= 0) out.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) out.push(add(a, add(b, a, -1), da / (da - db)));
    });
    return out.length >= 3 ? out : [];
  };
  return { hanging: piece(1), footwall: piece(-1) };
}

// The fault as a surface that follows its drawn trace. Each stretch of the trace has its own plane, with the same dip; a
// plane takes over from the one before it at the mitre line through the bend. Block pieces are cut along it.

const unit2 = (a, b) => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return length > 1e-9 ? [(b[0] - a[0]) / length, (b[1] - a[1]) / length] : null;
};

/**
 * trace: [[east, north], ...] on the ground, in order. dip in degrees and dipAzimuth (degrees, or a compass point) say
 * where the fault lies at depth: the trace shifted that way. Returns null when the trace has no length.
 */
export function faultSurface(trace, dip, dipAzimuth) {
  const dd = azimuthOf(dipAzimuth);
  const points = trace.filter((p, i) => i === 0 || Math.hypot(p[0] - trace[i - 1][0], p[1] - trace[i - 1][1]) > 1e-6);
  if (points.length < 2 || !Number.isFinite(dip) || dd === null) return null;
  const strips = [];
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const u = unit2(a, b);
    strips.push({ plane: faultPlane({ origin: [a[0], a[1], 0], strike: azimuthOf(Math.atan2(u[0], u[1]) / RAD), dip, dipDirection: dd }), u, from: a, to: b });
    lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const slant = faultPlane({ strike: dd - 90, dip, dipDirection: dd }).downDip;
  // Between strip i and i + 1: the plane through the bend, holding the line the bend takes at depth. Positive after it.
  const bends = [];
  for (let i = 0; i + 1 < strips.length; i++) {
    const [u1, u2] = [strips[i].u, strips[i + 1].u];
    const w = unit2([0, 0], [u1[0] + u2[0], u1[1] + u2[1]]);
    if (!w) { bends.push(null); continue; }
    const m = [-w[1], w[0], 0];
    const n = [m[1] * slant[2] - m[2] * slant[1], m[2] * slant[0] - m[0] * slant[2], m[0] * slant[1] - m[1] * slant[0]];
    const len = Math.hypot(...n);
    const sign = Math.sign(n[0] * w[0] + n[1] * w[1]) || 1;
    bends.push({ origin: [points[i + 1][0], points[i + 1][1], 0], normal: n.map((v) => (v * sign) / len) });
  }
  return { strips, bends, lengths, length: lengths.at(-1), points, dip, dipAzimuth: dd, slant };
}

/** Which strip of the surface a point is in: the first whose bend it has not passed. */
function stripAt(surface, point) {
  for (let j = 0; j < surface.bends.length; j++) {
    const b = surface.bends[j];
    if (b && dot(add(point, b.origin, -1), b.normal) < 0) return j;
  }
  return surface.strips.length - 1;
}

/** Km from a point to the fault surface, positive on the hanging-wall side (measured to the plane of the stretch it is beside). */
export const surfaceDistance = (surface, point) => signedDistance(surface.strips[stripAt(surface, point)].plane, point);

/** Clip a convex-or-not polygon to the part where distance(p) is on one side (Sutherland-Hodgman). */
function clipTo(points, distance, sign) {
  const out = [];
  const d = points.map((p) => distance(p) * sign);
  points.forEach((a, i) => {
    const j = (i + 1) % points.length;
    if (d[i] >= 0) out.push(a);
    if ((d[i] > 0 && d[j] < 0) || (d[i] < 0 && d[j] > 0)) out.push(add(a, add(points[j], a, -1), d[i] / (d[i] - d[j])));
  });
  return out.length >= 3 ? out : [];
}

/** A polygon cut along the surface: { hanging: [polygon, ...], footwall: [polygon, ...] }, each piece in one stretch. */
export function clipSurface(points, surface) {
  const result = { hanging: [], footwall: [] };
  let rest = points;
  // Each stretch takes what lies before its bend; the remainder goes on to the next.
  for (let j = 0; j < surface.strips.length && rest.length; j++) {
    const bend = surface.bends[j];
    const past = bend ? (p) => dot(add(p, bend.origin, -1), bend.normal) : null;
    const mine = past ? clipTo(rest, past, -1) : rest;
    rest = past ? clipTo(rest, past, 1) : [];
    if (!mine.length) continue;
    const sides = clipPolygon(mine, surface.strips[j].plane);
    if (sides.hanging.length) result.hanging.push(sides.hanging);
    if (sides.footwall.length) result.footwall.push(sides.footwall);
  }
  return result;
}

/** A line cut along the surface: [{ from, to, side }], side 1 on the hanging wall, -1 on the footwall. */
export function clipLine(a, b, surface) {
  const cutAt = (p, q, dp, dq) => add(p, add(q, p, -1), dp / (dp - dq));
  const crosses = (dp, dq) => (dp > 0 && dq < 0) || (dp < 0 && dq > 0);
  // Break the line at each bend, then at the fault plane of the stretch each part is in.
  let pieces = [[a, b]];
  for (const bend of surface.bends) {
    if (!bend) continue;
    pieces = pieces.flatMap(([p, q]) => {
      const [dp, dq] = [dot(add(p, bend.origin, -1), bend.normal), dot(add(q, bend.origin, -1), bend.normal)];
      if (!crosses(dp, dq)) return [[p, q]];
      const mid = cutAt(p, q, dp, dq);
      return [[p, mid], [mid, q]];
    });
  }
  const out = [];
  for (const [p, q] of pieces) {
    const plane = surface.strips[stripAt(surface, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2])].plane;
    const [dp, dq] = [signedDistance(plane, p), signedDistance(plane, q)];
    if (crosses(dp, dq)) {
      const mid = cutAt(p, q, dp, dq);
      out.push({ from: p, to: mid, side: dp > 0 ? 1 : -1 }, { from: mid, to: q, side: dq > 0 ? 1 : -1 });
    } else out.push({ from: p, to: q, side: dp + dq >= 0 ? 1 : -1 });
  }
  return out;
}

/**
 * A spot on the surface: alongKm from the middle of the trace (measured along it), depthKm down. Also the surface's
 * normal toward the hanging wall there, so arrows can be put a little to either side.
 */
export function pointOnSurface(surface, alongKm, depthKm) {
  const s = Math.max(0, Math.min(surface.length, surface.length / 2 + alongKm));
  let i = 1;
  while (i < surface.lengths.length - 1 && surface.lengths[i] < s) i++;
  const strip = surface.strips[i - 1];
  const t = s - surface.lengths[i - 1];
  const reach = depthKm / Math.max(0.05, Math.tan(surface.dip * RAD));
  const slant = [surface.slant[0], surface.slant[1]];
  const flat = Math.hypot(...slant) || 1;
  return {
    point: [strip.from[0] + strip.u[0] * t + (slant[0] / flat) * reach, strip.from[1] + strip.u[1] * t + (slant[1] / flat) * reach, -depthKm],
    normal: strip.plane.normal,
  };
}

/** A quake belongs to the selected fault when its hypocentre is within this many km of the plane (not of the trace). */
export const NEAR_PLANE_KM = 3;
export const isOnFault = (distanceKm, limit = NEAR_PLANE_KM) => Math.abs(distanceKm) <= limit;

/** How far each piece moves, in km, for a total slip: half each, the hanging wall along +slip. */
export function pieceOffsets(vector, total) {
  if (!vector) return null;
  return { hanging: vector.hanging.map((v) => (v * total) / 2), footwall: vector.footwall.map((v) => (v * total) / 2) };
}

/**
 * Pairs of slip arrows on the plane: for each spot, one arrow about offKm to the hanging side pointing along +slip and
 * one to the footwall side pointing along -slip. Spots are spread along the strike and over a range of depths.
 */
export function arrowPairs(plane, vector, { extent, depths, count = 3, offKm = 1 }) {
  if (!vector || count < 1) return [];
  const [z0, z1] = depths;
  const sin = Math.max(0.05, Math.sin(plane.dip * RAD));
  return Array.from({ length: count }, (_, i) => {
    const fraction = count === 1 ? 0 : (i / (count - 1) - 0.5) * 0.7;
    const depth = z0 + (z1 - z0) * (count === 1 ? 0.5 : [0.35, 0.65, 0.45][i % 3]);
    const on = add(add(plane.origin, plane.along, fraction * extent), plane.downDip, depth / sin);
    return {
      on,
      hanging: { from: add(on, plane.normal, offKm), dir: vector.hanging },
      footwall: { from: add(on, plane.normal, -offKm), dir: vector.footwall },
    };
  });
}

/** The first number of a value such as "(90.0,,)" (the data's best estimate), or a plain number; null if there is none. */
export function firstNumber(value) {
  if (Number.isFinite(value)) return value;
  const found = /-?\d+(\.\d+)?/.exec(String(value ?? ''));
  return found ? Number(found[0]) : null;
}

/** True when a rake goes against the sense the slip type names (a "Reverse" fault whose rake drops the hanging wall, and so on). */
export function rakeConflicts(rake, slipType) {
  const { normal, reverse, dextral, sinistral } = slipSenses(slipType);
  const along = Math.cos(rake * RAD);
  const up = Math.sin(rake * RAD);
  return (dextral && !sinistral && along > 0.3) || (sinistral && !dextral && along < -0.3) || (reverse && !normal && up < -0.3) || (normal && !reverse && up > 0.3);
}

/**
 * Catalogs whose rakes are known to use a different convention from the rest, and the degrees to add to bring them into
 * line. Applied when a fault is loaded; data/faults.geojson itself is never changed.
 *
 * Litchfield_NZ_2013 (Litchfield et al., 2013, New Zealand): its rakes are 180 degrees from the others. Dextral faults
 * are 0 instead of 180, reverse faults -90 instead of 90, sinistral 180 instead of 0. Of its faults with a rake, about
 * 98% contradict their own slip type as published; with 180 added, all but a few agree.
 * If the upstream data is ever fixed, the share that contradicts drops; `rakeCorrectionWarnings` says so and the entry
 * must be removed.
 */
export const RAKE_CORRECTIONS = { Litchfield_NZ_2013: 180 };

/** A rake in degrees, brought into -180 to 180. */
export const wrapRake = (degrees) => ((((degrees + 180) % 360) + 360) % 360) - 180;

/**
 * Per catalog: how many faults have a rake, and how many of those contradict their slip type as published (before any
 * correction). features are GeoJSON features with the GEM properties.
 */
export function rakeContradictions(features) {
  const rates = {};
  for (const { properties: p } of features) {
    const rake = firstNumber(p.average_rake);
    if (rake === null || rakeOf(p.slip_type) === null) continue;
    const entry = (rates[p.catalog_name ?? 'unknown'] ??= { withRake: 0, contradicting: 0, rate: 0 });
    entry.withRake++;
    if (rakeConflicts(rake, p.slip_type)) entry.contradicting++;
  }
  for (const entry of Object.values(rates)) entry.rate = entry.contradicting / entry.withRake;
  return rates;
}

/** Warnings for corrected catalogs whose rakes no longer mostly contradict: the upstream data was probably fixed. */
export function rakeCorrectionWarnings(rates, minRate = 0.5) {
  return Object.keys(RAKE_CORRECTIONS).filter((name) => rates[name] && rates[name].rate < minRate)
    .map((name) => `${name}: only ${Math.round(rates[name].rate * 100)}% of its rakes contradict their slip type, so the data may have been fixed upstream. Remove its entry from RAKE_CORRECTIONS in src/js/quake-motion.mjs.`);
}

/**
 * The rake to draw: the data's average rake when there is one; otherwise the one the slip type implies. A data rake that
 * contradicts the slip type is set aside for the type's (conflict is true so the caller can log it). estimated is true
 * when the angle was worked out from a mixed type (such as Dextral-Normal) and so is only a guess.
 */
export function faultRake(rakeValue, slipType, catalog = null) {
  const typed = rakeOf(slipType);
  const { normal, reverse, dextral, sinistral } = slipSenses(slipType);
  const mixed = (normal || reverse) && (dextral || sinistral);
  const raw = firstNumber(rakeValue);
  const data = raw === null ? null : wrapRake(raw + (RAKE_CORRECTIONS[catalog] ?? 0));
  if (data !== null) {
    if (typed !== null && rakeConflicts(data, slipType)) return { rake: typed, source: 'type', estimated: mixed, conflict: true };
    return { rake: data, source: 'data', estimated: false, conflict: false };
  }
  if (typed === null) return { rake: null, source: null, estimated: false, conflict: false };
  return { rake: typed, source: 'type', estimated: mixed, conflict: false };
}

/**
 * What loads the fault, drawn outside the block: one horizontal arrow on each outer side face, along the horizontal part
 * of that side's slip, so an oblique fault shows oblique arrows. The words come from the larger component of the rake:
 * sideways first when |cos| beats |sin|, otherwise up-and-down first, with the smaller one added when it is not tiny.
 */
export function pushArrows(vector, rake) {
  if (!vector || !Number.isFinite(rake)) return null;
  const flat = (v) => {
    const length = Math.hypot(v[0], v[1]);
    return length > 1e-6 ? [v[0] / length, v[1] / length, 0] : null;
  };
  let [hanging, footwall] = [flat(vector.hanging), flat(vector.footwall)];
  // A vertical dip-slip fault has no sideways part to follow: show it pulled apart or squeezed across the fault.
  if (!hanging) {
    const out = vector.plane.normal;
    const sign = Math.sin(rake * RAD) < 0 ? 1 : -1; // normal: hanging side moves away from the plane
    hanging = flat([out[0] * sign, out[1] * sign, 0]);
    footwall = hanging.map((c) => -c);
  }
  const side = Math.cos(rake * RAD);
  const dip = Math.sin(rake * RAD);
  const sideways = side === 0 ? null : 'sliding past';
  const dipWords = Math.abs(dip) < 1e-9 ? null : dip > 0 ? 'squeezed together' : 'pulled apart';
  const [major, minor, minorSize] = Math.abs(side) > Math.abs(dip) ? [sideways, dipWords, Math.abs(dip)] : [dipWords, sideways, Math.abs(side)];
  const words = minor && minorSize >= 0.2 ? `${major}, and ${minor} a little` : major;
  return { hanging, footwall, kind: Math.abs(side) > Math.abs(dip) ? 'slide' : dip > 0 ? 'squeeze' : 'pull', words };
}

// --- Timing of the quake moment ---------------------------------------------------------------------------------------

export const SHAKE_SECONDS = 0.45;
export const RIPPLE_SECONDS = 1.3;
export const PAUSE_SECONDS = 1.5;
export const PAUSE_MAG = 3.5;

/** How hard the block shakes, 0 to 1. Every quake shakes it a little, and a bigger one more: about 0.25 at M1.4, 0.65 at M2.9, 1 at M5. */
export const shakeStrength = (mag) => (Number.isFinite(mag) ? 0.12 + 0.88 * Math.max(0, Math.min(1, (mag - 1) / 4)) : 0);

/** Shake offset in units of the amplitude, [x, y], this many seconds after a quake: it dies away over 0.45 s. */
export function shakeAt(age, mag) {
  const strength = shakeStrength(mag);
  if (!strength || age < 0 || age >= SHAKE_SECONDS) return [0, 0];
  const decay = 1 - age / SHAKE_SECONDS;
  const phase = age * 2 * Math.PI * 9;
  return [Math.sin(phase) * strength * decay, Math.cos(phase * 1.3) * 0.5 * strength * decay];
}

/** Three rings spreading from the hypocentre: scale from 1 to 4.5 and fading out over 1.3 s, each 0.18 s after the last. */
export function ripplesAt(age) {
  return [0, 1, 2].map((k) => {
    const p = (age - k * 0.18) / RIPPLE_SECONDS;
    if (p < 0 || p >= 1) return null;
    const ease = 1 - (1 - p) ** 2;
    return { scale: 1 + 3.5 * ease, opacity: 0.9 * (1 - ease) };
  }).filter(Boolean);
}

/** The near pair of slip arrows lengthens briefly, then settles: a factor from 1 up to 1.8 and back over a second. */
export const arrowSurge = (age) => (age < 0 || age >= 1 ? 1 : 1 + 0.8 * Math.sin(Math.PI * age));

/** How long the turning camera waits at a quake, in seconds. */
export const cameraPause = (mag) => (mag >= PAUSE_MAG ? PAUSE_SECONDS : 0);

const EIGHT = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** A slip vector in words, such as "up and toward the south-west": its sideways part by compass, and up or down when steep. */
export function directionWords(vector) {
  if (!vector) return null;
  const flat = Math.hypot(vector[0], vector[1]);
  const parts = [];
  if (Math.abs(vector[2]) > 0.25) parts.push(vector[2] > 0 ? 'up' : 'down');
  if (flat > 0.25) parts.push(`toward the ${EIGHT[Math.round(norm360(Math.atan2(vector[0], vector[1]) / RAD) / 45) % 8]}`);
  return parts.join(' and ');
}

/** The compass point (such as "north-east") of an azimuth in degrees. */
export const compassWord = (azimuth) => EIGHT[Math.round(norm360(azimuth) / 45) % 8];

/**
 * Km from a point to the fault itself: across the surface of the stretch it is beside, and, past either end of the
 * trace, along it too, so a quake off the end of a fault is not counted as on it.
 */
export function distanceToFault(surface, point) {
  const j = stripAt(surface, point);
  const strip = surface.strips[j];
  const across = Math.abs(signedDistance(strip.plane, point));
  const along = (point[0] - strip.from[0]) * strip.u[0] + (point[1] - strip.from[1]) * strip.u[1];
  const length = Math.hypot(strip.to[0] - strip.from[0], strip.to[1] - strip.from[1]);
  const past = j === 0 && along < 0 ? -along : j === surface.strips.length - 1 && along > length ? along - length : 0;
  return Math.hypot(across, past);
}
