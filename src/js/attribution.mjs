// Which mapped fault an earthquake most likely belongs to, and which way it slipped. A quake is never placed on a
// fault by where its dot is alone: the location is uncertain, so each nearby fault is weighed by how far it is in
// terms of that uncertainty, and, where USGS has published a focal mechanism, by whether the fault's orientation and
// sense of motion agree with it. Pure functions, so they can be tested.
import { faultPlane, slipVector } from './quake-motion.mjs';

const RAD = Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

/** Typical location errors in km when USGS has not given them, and the error in where a fault is mapped. */
export const DEFAULT_HORIZONTAL_KM = 3;
export const DEFAULT_DEPTH_KM = 4;
export const MAP_ERROR_KM = 2;
/** The weight of "a fault that is not on the map", against the mapped candidates. */
export const UNMAPPED_WEIGHT = 0.12;
/** How far the orientation and the slip direction may differ (degrees) before a mechanism stops agreeing. */
const ORIENTATION_SIGMA = 25;
const SLIP_SIGMA = 45;

const numberOf = (value) => {
  const n = Number(value);
  return value !== undefined && value !== null && value !== '' && Number.isFinite(n) ? n : null;
};

/**
 * What the USGS event record says that attribution needs: the two nodal planes of the moment tensor (or else the focal
 * mechanism), and how well the location is known (km). Anything missing is null.
 */
export function parseDetail(geojson) {
  const products = geojson?.properties?.products ?? {};
  const props = (name) => (products[name] ?? []).map((p) => p?.properties ?? {});
  const planeOf = (p, n) => {
    const [strike, dip, rake] = ['strike', 'dip', 'rake'].map((k) => numberOf(p[`nodal-plane-${n}-${k}`]));
    return strike === null || dip === null || rake === null ? null : { strike, dip, rake };
  };
  let planes = null;
  let kind = null;
  for (const name of ['moment-tensor', 'focal-mechanism']) {
    const found = props(name).map((p) => [planeOf(p, 1), planeOf(p, 2)]).find(([a, b]) => a && b);
    if (found) {
      planes = found;
      kind = name;
      break;
    }
  }
  const origin = props('origin')[0] ?? {};
  return { planes, kind, horizontalError: numberOf(origin['horizontal-error']), depthError: numberOf(origin['vertical-error']) };
}

/** Plain words for a rake: how the two sides of a fault move past each other. */
export function senseOfRake(rake) {
  if (!Number.isFinite(rake)) return null;
  const r = ((((rake + 180) % 360) + 360) % 360) - 180;
  const [up, along] = [Math.sin(r * RAD), Math.cos(r * RAD)];
  const side = along > 0 ? 'left-lateral' : 'right-lateral';
  if (Math.abs(up) < 0.38) return `${side} strike-slip`;
  if (Math.abs(along) < 0.38) return up > 0 ? 'reverse (thrust)' : 'normal';
  return `${up > 0 ? 'reverse' : 'normal'} with ${side} motion`;
}

/**
 * How well a focal mechanism agrees with a fault: { factor 0..1, slip } where slip is the motion of the fault's hanging
 * wall (a unit vector, east north up) that the mechanism gives. The mechanism has two planes and only one is the fault,
 * so the one that fits better is used. candidate: { plane, vector, dipKnown } as made by faultPlane and slipVector.
 */
export function mechanismFit(planes, candidate) {
  let best = null;
  for (const [index, p] of planes.entries()) {
    const mine = faultPlane({ strike: p.strike, dip: p.dip });
    const vector = slipVector(p.strike, p.dip, p.rake);
    if (!vector) continue;
    const same = dot(mine.normal, candidate.plane.normal) >= 0;
    let angle;
    if (candidate.dipKnown) {
      angle = Math.acos(clamp1(Math.abs(dot(mine.normal, candidate.plane.normal)))) / RAD;
    } else {
      // Only the direction of the fault is known: compare strikes, which repeat every 180 degrees.
      const d = ((((mine.strike - candidate.plane.strike) % 180) + 180) % 180);
      angle = Math.min(d, 180 - d);
    }
    // The hanging wall of the fault is the footwall of this plane when the two lean opposite ways.
    const slip = same ? vector.hanging : vector.footwall;
    let factor = Math.exp(-(angle * angle) / (2 * ORIENTATION_SIGMA ** 2));
    if (candidate.vector) {
      const apart = Math.acos(clamp1(dot(slip, candidate.vector.hanging))) / RAD;
      factor *= Math.exp(-(apart * apart) / (2 * SLIP_SIGMA ** 2));
    }
    if (!best || factor > best.factor) best = { factor, slip, plane: index, rake: p.rake };
  }
  if (!best) return null;
  // Slip lies in the fault's plane: remove any part across it.
  const n = candidate.plane.normal;
  const across = dot(best.slip, n);
  const flat = best.slip.map((v, i) => v - across * n[i]);
  const length = Math.hypot(...flat);
  return { ...best, slip: length > 0.2 ? flat.map((v) => v / length) : best.slip };
}

/**
 * Weighs the candidate faults for one earthquake. candidates: [{ key, name, distanceKm, plane, vector, dipKnown }], the
 * distance being from the hypocentre to the fault itself. detail: from parseDetail, or null. Returns
 * { ranked: [{ key, name, distanceKm, share, fit, ref }], other, label, top, mechanism } where the shares and `other` (the
 * chance it is on a fault that is not mapped) add to 1, and label is 'likely', 'possible' or 'unattributed'.
 */
export function rankFaults(candidates, detail = null) {
  const horizontal = detail?.horizontalError ?? DEFAULT_HORIZONTAL_KM;
  const vertical = detail?.depthError ?? DEFAULT_DEPTH_KM;
  const best = new Map();
  for (const c of candidates) {
    if (!Number.isFinite(c.distanceKm)) continue;
    // A fault's offset from the quake is measured across it, so a steep fault feels the horizontal error and a flat one the depth error.
    const dip = (c.plane?.dip ?? 90) * RAD;
    const sigma = Math.hypot(horizontal * Math.sin(dip), vertical * Math.cos(dip), MAP_ERROR_KM);
    const fit = detail?.planes && c.plane ? mechanismFit(detail.planes, c) : null;
    // A mechanism that disagrees lowers the weight but never to nothing: the mapped orientation may be rough.
    const weight = Math.exp(-(c.distanceKm ** 2) / (2 * sigma ** 2)) * (fit ? 0.1 + 0.9 * fit.factor : 1);
    const entry = { key: c.key, name: c.name, distanceKm: c.distanceKm, weight, fit, ref: c.ref };
    // A fault can come in several pieces inside the block: the nearest piece stands for it.
    if (!best.has(c.key) || weight > best.get(c.key).weight) best.set(c.key, entry);
  }
  const all = [...best.values()].sort((a, b) => b.weight - a.weight);
  const total = all.reduce((s, e) => s + e.weight, 0) + UNMAPPED_WEIGHT;
  const ranked = all.map((e) => ({ key: e.key, name: e.name, distanceKm: e.distanceKm, share: e.weight / total, fit: e.fit, ref: e.ref })).filter((e) => e.share >= 0.02);
  const other = UNMAPPED_WEIGHT / total;
  const [first, second] = ranked;
  let label = 'unattributed';
  if (first && first.share >= 0.6 && first.share >= 2 * (second?.share ?? 0)) label = 'likely';
  else if (first && first.share >= 0.3) label = 'possible';
  return { ranked, other, label, top: label === 'unattributed' ? null : first, mechanism: Boolean(detail?.planes) };
}
