// Plates that sink underground (subduction zones), from the USGS Slab2 model.
// slabs: { regions: [name], lines: [[regionIndex, depthKm, [lon, lat, lon, lat, ...]]] }, one line per depth contour.
import { el } from './format.mjs';

const KM_PER_DEGREE = 111.195;
const roundTo = (value, step) => Math.round(value / step) * step;

/**
 * Slab2 names the subduction zone, not the plate that dives. This says which plate sinks there, so a card can name it
 * correctly. The second name is the matching plate in the PB2002 plate outlines.
 */
const SINKING = {
  Cascadia: ['Juan de Fuca (Gorda) plate', 'Juan de Fuca'],
  Alaska: ['Pacific plate', 'Pacific'],
  'Kamchatka-Kuril Islands-Japan': ['Pacific plate', 'Pacific'],
  'Izu-Bonin': ['Pacific plate', 'Pacific'],
  Kermadec: ['Pacific plate', 'Pacific'],
  'Central America': ['Cocos plate', 'Cocos'],
  'South America': ['Nazca plate', 'Nazca'],
  'Sumatra-Java': ['Indo-Australian plate', 'Australia'],
  Himalaya: ['Indian plate', 'India'],
  'Hindu Kush': ['Indian plate', 'India'],
  Pamir: ['Eurasian plate', 'Eurasia'],
  Caribbean: ['North American plate', 'North America'],
  'Hellenic Arc': ['African plate', 'Africa'],
  Calabria: ['African (Ionian) plate', 'Africa'],
  'Manila Trench': ['South China Sea (Eurasian) plate', 'Sunda'],
  'Scotia Sea': ['South American plate', 'South America'],
  Sulawesi: ['Molucca Sea plate', 'Molucca Sea'],
  Halmahera: ['Molucca Sea plate', 'Molucca Sea'],
  Cotabato: ['Celebes Sea plate', 'Sunda'],
  Ryukyu: ['Philippine Sea plate', 'Philippine Sea'],
  Philippines: ['Philippine Sea plate', 'Philippine Sea'],
  Puysegur: ['Australian plate', 'Australia'],
  'Solomon Islands': ['Australian plate', 'Australia'],
  Vanuatu: ['Australian plate', 'Australia'],
  'New Guinea': ['Australian plate', 'Australia'],
  Makran: ['Arabian plate', 'Arabia'],
  'Muertos Trough': ['Caribbean plate', 'Caribbean'],
};
export const sinkingPlate = (region) => ({ name: SINKING[region]?.[0] ?? `${region} plate`, pb: SINKING[region]?.[1] ?? null });

/** Plates are slate blue everywhere: pale where shallow, dark where deep, in four clearly different steps. */
export function slabColor(depth) {
  if (depth <= 60) return 'hsl(222 24% 74%)';
  if (depth <= 150) return 'hsl(222 22% 60%)';
  if (depth <= 250) return 'hsl(222 24% 45%)';
  return 'hsl(224 30% 28%)';
}

/** Only four depths are drawn on the map, so it stays readable; the 3D view uses every contour. */
export const MAP_DEPTHS = [40, 100, 200, 300];
export const mapContours = (slabs) => slabs.lines.filter(([, depth]) => MAP_DEPTHS.includes(depth));

/** Kilometres east and north of a point, flat-earth, good for the short distances used here. */
const offset = (from, lon, lat) => {
  let dLon = lon - from.lon;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  return [dLon * Math.cos((from.lat * Math.PI) / 180) * KM_PER_DEGREE, (lat - from.lat) * KM_PER_DEGREE];
};

function nearestPoint(line, at) {
  const flat = line[2];
  let best = { km: Infinity, lon: 0, lat: 0 };
  for (let i = 0; i < flat.length; i += 2) {
    const [x, y] = offset(at, flat[i], flat[i + 1]);
    const km = Math.hypot(x, y);
    if (km < best.km) best = { km, lon: flat[i], lat: flat[i + 1] };
  }
  return best;
}

/** The contour closest to a place, with how far away it is, or null if none is within maxKm. */
export function nearestContour(slabs, at, maxKm) {
  let best = null;
  for (const line of slabs.lines) {
    const p = nearestPoint(line, at);
    if (p.km <= maxKm && (!best || p.km < best.km)) best = { line, km: p.km };
  }
  return best;
}

/**
 * How deep the top of the sinking plate is below a place, found between the two nearest contours,
 * or null when the place is not above a plate. Returns { depth, region }.
 */
export function slabDepthAt(slabs, at) {
  const first = nearestContour(slabs, at, 80);
  if (!first) return null;
  let second = null;
  for (const line of slabs.lines) {
    if (line[0] !== first.line[0] || line[1] === first.line[1]) continue;
    const p = nearestPoint(line, at);
    if (p.km <= 80 && (!second || p.km < second.km)) second = { line, km: p.km, lon: p.lon, lat: p.lat };
  }
  const region = slabs.regions[first.line[0]];
  if (!second) return null;
  // The place has to lie between the two contours, not off the edge of the plate.
  const a = nearestPoint(first.line, at);
  const [x, y] = offset({ lat: a.lat, lon: a.lon }, second.lon, second.lat);
  const between = Math.hypot(x, y);
  if (first.km + second.km > between * 1.25 + 1) return null;
  const total = first.km + second.km;
  const depth = total === 0 ? first.line[1] : (first.line[1] * second.km + second.line[1] * first.km) / total;
  return { depth, region };
}

/** Where a quake sits relative to the sinking plate, in plain words, or null if there is no plate there. */
export function slabNote(slabs, quake) {
  if (!slabs || quake.depth === null) return null;
  const slab = slabDepthAt(slabs, quake);
  if (!slab) return null;
  const plate = roundTo(slab.depth, 5);
  const gap = quake.depth - slab.depth;
  const km = roundTo(Math.abs(gap), 5);
  const where = Math.abs(gap) <= 8
    ? 'right where the two plates meet'
    : gap < 0
      ? `about ${km} km above the sinking plate, in the ground it slides beneath`
      : `about ${km} km below the top of the sinking plate, inside the plate itself`;
  return `The ${sinkingPlate(slab.region).name} dives underground here (the ${slab.region} subduction zone). Its top is about ${plate} km down. This quake is ${where}.`;
}

/** The small card shown when a plate depth line is clicked. */
export function slabCard(slabs, line) {
  const box = el('div', 'popup');
  box.append(
    el('strong', null, `The plate is about ${line[1]} km down here`),
    el('p', null, `One plate is sliding down beneath another (the ${slabs.regions[line[0]]} subduction zone, where the ${sinkingPlate(slabs.regions[line[0]]).name} dives). Along this line, the top of the sinking plate is about ${line[1]} km below the ground. The deeper lines are further from where the plates meet at the surface.`),
    el('p', 'muted', 'Sinking plates cause the largest earthquakes on Earth. Source: USGS Slab2 model.'),
  );
  return box;
}

/** Distance in km from a place to a line (flat list of lon, lat pairs), and the closest point's index. */
export function distanceToLine(flat, at) {
  let best = Infinity;
  for (let i = 0; i + 3 < flat.length; i += 2) {
    const [ax, ay] = offset(at, flat[i], flat[i + 1]);
    const [bx, by] = offset(at, flat[i + 2], flat[i + 3]);
    const [dx, dy] = [bx - ax, by - ay];
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
    best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
  }
  return best;
}

/** Fills short runs of missing depths (null) between two known ones with a straight line, so a line does not break up. */
export function fillGaps(depths, maxGap) {
  const out = [...depths];
  let last = -1;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === null) continue;
    if (last >= 0 && i - last > 1 && i - last - 1 <= maxGap) {
      for (let k = last + 1; k < i; k++) out[k] = out[last] + ((out[i] - out[last]) * (k - last)) / (i - last);
    }
    last = i;
  }
  return out;
}

/**
 * The shape of a sinking plate along a cut, from points of [km along the cut, depth] (null where there is none).
 * down is +1 when the plate gets deeper toward the right, -1 toward the left. ordered runs from the shallow end to the
 * deep end, smoothed. trench is where its top would reach the surface, in km along the cut.
 */
export function plateShape(points) {
  const known = points.filter(Boolean);
  if (known.length < 4) return null;
  const down = Math.sign(known.at(-1)[0] - known[0][0]) * Math.sign(known.at(-1)[1] - known[0][1]) || 1;
  const raw = down > 0 ? known : [...known].reverse();
  const ordered = raw.map(([px], i) => {
    const near = raw.slice(Math.max(0, i - 3), i + 4);
    return [px, near.reduce((sum, p) => sum + p[1], 0) / near.length];
  });
  // The surface point comes from the measured depths, before smoothing.
  const first = raw[0];
  const second = raw[Math.min(6, raw.length - 1)];
  const slope = Math.max(0.05, (second[1] - first[1]) / (Math.abs(second[0] - first[0]) || 1));
  const trench = first[0] - down * Math.min(first[1] / slope, 150);
  return { down, ordered, trench };
}
