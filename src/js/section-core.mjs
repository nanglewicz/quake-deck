// Pure geometry for vertical slices: projection, fault crossings, dip, and fault attributes.
// Points are { lat, lon }. Distances are in km. Azimuths are degrees clockwise from north.

const RAD = Math.PI / 180;
const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON = 111.32;
/** Longitude difference in -180..180, so slices can cross the date line. */
export const lonDelta = (lon, from) => ((((lon - from + 180) % 360) + 360) % 360) - 180;
const wrapLon = (lon) => lonDelta(lon, 0);

/** A flat local frame for the slice from a to b: s runs along it, d is to its left. */
export function makeSection(a, b) {
  const kx = KM_PER_DEG_LON * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const toXY = (p) => ({ x: lonDelta(p.lon, a.lon) * kx, y: (p.lat - a.lat) * KM_PER_DEG_LAT });
  const end = toXY(b);
  const length = Math.hypot(end.x, end.y);
  const u = { x: end.x / length, y: end.y / length };
  const locate = (p) => {
    const q = toXY(p);
    return { s: q.x * u.x + q.y * u.y, d: u.x * q.y - u.y * q.x };
  };
  const pointAt = (s, d = 0) => ({
    lat: a.lat + (s * u.y + d * u.x) / KM_PER_DEG_LAT,
    lon: wrapLon(a.lon + (s * u.x - d * u.y) / kx),
  });
  return { a, b, length, azimuth: azimuthOf(u.x, u.y), toXY, locate, pointAt };
}

export const azimuthOf = (east, north) => (Math.atan2(east, north) / RAD + 360) % 360;

export function samplePoints(section, count) {
  return Array.from({ length: count }, (_, i) => section.pointAt((section.length * i) / (count - 1)));
}

/** Reads the dataset's "(best,min,max)" strings. Returns null when no number is recorded. */
export function parseTriple(value) {
  if (value === null || value === undefined) return null;
  const parts = String(value).replace(/[()]/g, '').split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
  if (parts.length > 3) return null;
  const [best, min, max] = [0, 1, 2].map((i) => (Number.isFinite(parts[i]) ? parts[i] : null));
  if (best === null && min === null && max === null) return null;
  return { best, min, max };
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** Dip direction as an azimuth, 'vertical', or null. Accepts compass letters or degrees. */
export function parseDipDirection(value) {
  if (value === null || value === undefined) return null;
  const first = String(value).trim().toUpperCase().split(/,|\s+O\s+/)[0].trim();
  if (first === 'V' || first === 'VERTICAL') return 'vertical';
  if (first === '') return null;
  const degrees = Number(first);
  if (Number.isFinite(degrees)) return ((degrees % 360) + 360) % 360;
  const index = COMPASS.indexOf(first);
  return index < 0 ? null : index * 22.5;
}

export const angleBetween = (a, b) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

/** Direction of the trace around segment i, measured over at least a few km to smooth out kinks. */
export function strikeAt(section, coords, i, spanKm = 6) {
  const at = (k) => section.toXY({ lon: coords[k][0], lat: coords[k][1] });
  let from = i;
  let to = i + 1;
  const distance = () => Math.hypot(at(to).x - at(from).x, at(to).y - at(from).y);
  while (distance() < spanKm && (from > 0 || to < coords.length - 1)) {
    if (from > 0) from--;
    if (to < coords.length - 1) to++;
  }
  return azimuthOf(at(to).x - at(from).x, at(to).y - at(from).y);
}

/** Where fault traces cross the slice. */
export function faultCrossings(section, features) {
  const hits = [];
  for (const feature of features) {
    const coords = feature.geometry.coordinates;
    let previous = section.locate({ lon: coords[0][0], lat: coords[0][1] });
    for (let i = 1; i < coords.length; i++) {
      const next = section.locate({ lon: coords[i][0], lat: coords[i][1] });
      // The slice is the d = 0 line, so a crossing is a change of side.
      if ((previous.d <= 0 && next.d > 0) || (previous.d > 0 && next.d <= 0)) {
        const t = previous.d / (previous.d - next.d);
        const s = previous.s + t * (next.s - previous.s);
        // A jump across the far side of the world is not a real segment.
        if (s >= 0 && s <= section.length && Math.abs(next.s - previous.s) < 2000) {
          hits.push({ feature, s, strike: strikeAt(section, coords, i - 1) });
        }
      }
      previous = next;
    }
  }
  return hits.sort((x, y) => x.s - y.s);
}

/** The fault segment closest to a point, if within maxKm. */
export function nearestFault(point, features, maxKm) {
  const frame = makeSection(point, { lat: point.lat, lon: point.lon + 1 });
  const reach = maxKm / KM_PER_DEG_LAT;
  let best = null;
  for (const feature of features) {
    const coords = feature.geometry.coordinates;
    for (let i = 1; i < coords.length; i++) {
      // Cheap latitude rejection before projecting.
      if (Math.min(coords[i - 1][1], coords[i][1]) > point.lat + reach) continue;
      if (Math.max(coords[i - 1][1], coords[i][1]) < point.lat - reach) continue;
      const p = frame.toXY({ lon: coords[i - 1][0], lat: coords[i - 1][1] });
      const q = frame.toXY({ lon: coords[i][0], lat: coords[i][1] });
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      if (Math.abs(dx) > 5000) continue;
      const t = Math.max(0, Math.min(1, -(p.x * dx + p.y * dy) / (dx * dx + dy * dy || 1)));
      const x = p.x + t * dx;
      const y = p.y + t * dy;
      const distance = Math.hypot(x, y);
      if (distance <= maxKm && (!best || distance < best.distance)) {
        best = { feature, segment: i - 1, distance, point: frame.pointAt(x, y) };
      }
    }
  }
  return best;
}

/** What the dataset records about a fault's shape at depth. */
export function faultShape(properties) {
  const dip = parseTriple(properties.average_dip);
  const direction = parseDipDirection(properties.dip_dir);
  const dipBest = dip ? (dip.best ?? dip.min ?? dip.max) : null;
  const vertical = direction === 'vertical' || (dipBest !== null && dipBest >= 89.5);
  const upper = parseTriple(properties.upper_seis_depth);
  const lower = parseTriple(properties.lower_seis_depth);
  return {
    dip,
    dipBest: vertical ? 90 : dipBest,
    direction: typeof direction === 'number' ? direction : null,
    vertical,
    upper: upper?.best ?? null,
    lower,
    lowerBest: lower ? (lower.best ?? lower.max ?? lower.min) : null,
    /** True when the angle underground can be drawn without guessing. */
    drawable: vertical || (dipBest !== null && dipBest > 0 && typeof direction === 'number'),
  };
}

/**
 * How a fault looks in the slice: which way it leans (+1 toward the end of the slice) and
 * the apparent dip, which is shallower than the true dip when the slice crosses at an angle.
 */
export function sectionDip(shape, strike, sectionAzimuth) {
  if (!shape.drawable) return null;
  if (shape.vertical) return { side: 1, apparent: () => 90 };
  // The true dip is at right angles to the trace, on the side the dataset names.
  const [dipAzimuth] = [strike + 90, strike - 90]
    .map((a) => (a + 360) % 360)
    .sort((x, y) => angleBetween(x, shape.direction) - angleBetween(y, shape.direction));
  const along = Math.cos(angleBetween(dipAzimuth, sectionAzimuth) * RAD);
  return {
    side: along >= 0 ? 1 : -1,
    apparent: (dip) => Math.atan(Math.tan(dip * RAD) * Math.abs(along)) / RAD,
  };
}

/** Horizontal distance from the surface trace at a given depth. */
export const offsetAtDepth = (depth, apparentDip) =>
  apparentDip >= 89.99 ? 0 : depth / Math.tan(Math.max(apparentDip, 1) * RAD);

/** Sense of movement, for the arrows in the slice. */
export function slipSense(slipType = '') {
  const text = slipType ?? '';
  return {
    vertical: /Normal/.test(text) ? 'normal' : /Reverse|Thrust/.test(text) ? 'reverse' : null,
    lateral: /Dextral/.test(text) ? 'right' : /Sinistral/.test(text) ? 'left' : null,
  };
}

const number = (v) => +v.toFixed(2);

function range(value, unit) {
  const t = parseTriple(value);
  if (!t) return value ? String(value) : null; // some entries are free text
  const spread = t.min !== null && t.max !== null && t.min !== t.max ? `${number(t.min)}–${number(t.max)}` : null;
  if (t.best === null) return `${spread ?? number(t.min ?? t.max)}${unit}`;
  return `${number(t.best)}${unit}${spread ? ` (range ${spread})` : ''}`;
}

/** Every recorded attribute as [label, text] pairs, leaving out what is missing. */
export function faultDetails(p) {
  const rows = [
    ['Movement', p.slip_type?.replaceAll('_', ' ')],
    ['Dip', range(p.average_dip, '°')],
    ['Dips toward', p.dip_dir],
    ['Rake', range(p.average_rake, '°')],
    ['Top of quake zone', range(p.upper_seis_depth, ' km')],
    ['Bottom of quake zone', range(p.lower_seis_depth, ' km')],
    ['Net slip rate', range(p.net_slip_rate, ' mm/yr')],
    ['Strike-slip rate', range(p.strike_slip_rate, ' mm/yr')],
    ['Shortening rate', range(p.shortening_rate, ' mm/yr')],
    ['Vertical rate', range(p.vert_sep_rate, ' mm/yr')],
    ['Downthrown side', p.downthrown_side_dir ?? p.downthrown_side_id],
    ['Last movement (as recorded)', p.last_movement],
    ['Activity confidence (code)', p.activity_confidence],
    ['Data quality (code)', p.epistemic_quality],
    ['Exposure quality (code)', p.exposure_quality],
    ['Mapping accuracy (as recorded)', p.accuracy],
    ['Fault system', p.fs_name],
    ['Catalog', [p.catalog_name, p.catalog_id].filter(Boolean).join(', ')],
    ['Reference', p.reference],
    ['Notes', p.notes],
  ];
  return rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)]);
}

function measureTrace(feature) {
  const trace = feature.geometry.coordinates.map(([lon, lat]) => ({ lat, lon }));
  const at = [0];
  for (let i = 1; i < trace.length; i++) at.push(at[i - 1] + makeSection(trace[i - 1], trace[i]).length);
  return { trace, at, total: at.at(-1) };
}

/** The part of a fault trace between two distances (km) from its first point. */
export function faultStretch(feature, from, to) {
  const { trace, at, total } = measureTrace(feature);
  const start = Math.max(0, Math.min(from, total));
  const end = Math.max(start, Math.min(to, total));
  const pointAlong = (u) => {
    let i = 1;
    while (i < at.length - 1 && at[i] < u) i++;
    const frame = makeSection(trace[i - 1], trace[i]);
    return frame.length ? frame.pointAt(u - at[i - 1]) : trace[i];
  };
  const inside = trace.filter((_, i) => at[i] > start + 1e-6 && at[i] < end - 1e-6);
  const points = [pointAlong(start), ...inside, pointAlong(end)];
  return { points, start, end, length: end - start, total, center: pointAlong((start + end) / 2) };
}

/** Distance along the trace of a point on (or near) the given segment. */
export function distanceAlong({ feature, segment, point }) {
  const { trace, at } = measureTrace(feature);
  const into = makeSection(trace[segment], point).length || 0;
  return at[segment] + Math.min(at[segment + 1] - at[segment], into);
}

/**
 * The stretch of a given length centred on a clicked point. It slides inward when the click
 * is near an end, and is shorter only if the whole trace is.
 */
export function faultPortion(picked, lengthKm) {
  const { total } = measureTrace(picked.feature);
  const start = Math.max(0, Math.min(distanceAlong(picked) - lengthKm / 2, total - lengthKm));
  return faultStretch(picked.feature, start, start + lengthKm);
}

/** Evenly spaced points along a path. */
export function pointsAlong(points, count) {
  const parts = points.slice(1).map((p, i) => makeSection(points[i], p));
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  return Array.from({ length: count }, (_, k) => {
    let u = (total * k) / (count - 1);
    let i = 0;
    while (i < parts.length - 1 && u > parts[i].length) u -= parts[i++].length;
    return parts[i].length ? parts[i].pointAt(u) : parts[i].a;
  });
}

/**
 * Where a point sits relative to a stretch of fault: u along it, d to its left (negative to
 * the right). Returns null when the point lies past either end.
 */
export function relativeToFault(points, point) {
  let best = null;
  let before = 0;
  const frame = makeSection(point, { lat: point.lat, lon: point.lon + 1 });
  for (let i = 1; i < points.length; i++) {
    const p = frame.toXY(points[i - 1]);
    const q = frame.toXY(points[i]);
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy);
    if (!length || Math.abs(dx) > 5000) continue;
    const raw = -(p.x * dx + p.y * dy) / (length * length);
    const t = Math.max(0, Math.min(1, raw));
    const distance = Math.hypot(p.x + t * dx, p.y + t * dy);
    if (!best || distance < best.distance) {
      const past = (i === 1 && raw < 0) || (i === points.length - 1 && raw > 1);
      // Cross product of the segment direction and the vector from the segment to the point.
      const left = dx * -p.y - dy * -p.x >= 0;
      best = { distance, past, u: before + t * length, d: left ? distance : -distance };
    }
    before += length;
  }
  return !best || best.past ? null : { u: best.u, d: best.d };
}

/**
 * The frame for looking at a stretch of fault: which way the cut across it runs (toward the
 * side the fault dips, else roughly eastward) and which side of the trace is "positive".
 */
export function faultFrame(portion) {
  const frame = makeSection(portion.center, { lat: portion.center.lat, lon: portion.center.lon + 1 });
  const coords = portion.points.map((p) => [p.lon, p.lat]);
  const near = nearestFault(portion.center, [{ geometry: { coordinates: coords }, properties: {} }], 50);
  const strike = strikeAt(frame, coords, near?.segment ?? 0);
  return {
    strike,
    heading(direction) {
      const heading = (strike + 90) % 360;
      const target = direction ?? 90;
      const opposite = (heading + 180) % 360;
      return angleBetween(opposite, target) < angleBetween(heading, target) ? opposite : heading;
    },
    /** +1 when the left of the trace is the positive side of a cut toward heading. */
    leftSign: (heading) => (angleBetween(heading, (strike + 270) % 360) < 90 ? 1 : -1),
  };
}

/** The line across the fault, through its centre, reaching halfWidth to each side. */
export function crossLine(center, heading, halfWidth) {
  const frame = makeSection(center, { lat: center.lat, lon: center.lon + 1 });
  const end = (k) => frame.pointAt(k * halfWidth * Math.sin(heading * RAD), k * halfWidth * Math.cos(heading * RAD));
  return [end(-1), end(1)];
}

/** A sensible half-width: wide enough to show a dipping fault down to its bottom. */
export function autoHalfWidth(shape) {
  const reach = shape.drawable && shape.lowerBest ? offsetAtDepth(shape.lowerBest, shape.dipBest) : 0;
  return Math.round(Math.min(150, Math.max(20, reach * 1.4)) / 5) * 5;
}

/**
 * Distance from a point in the cut (x across from the trace, depth) to the modeled fault plane.
 * Null when the fault's angle is not recorded.
 */
export function planeDistance(x, depth, shape, side, maxDepth) {
  if (!shape.drawable) return null;
  const top = shape.upper ?? 0;
  const bottom = shape.lowerBest ?? maxDepth;
  const x1 = side * offsetAtDepth(top, shape.dipBest);
  const x2 = side * offsetAtDepth(bottom, shape.dipBest);
  const dx = x2 - x1;
  const dz = bottom - top;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (depth - top) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x1 + t * dx - x, top + t * dz - depth);
}

/** A fault's name without segment, version and catalog notes, for a small map tag. */
export const shortFaultName = (name) =>
  (name ?? '').replace(/\s*\([^)]*\)/g, '').replace(/\s+(\d{4}\s+CFM|CFM|rev|alt\s*\d*)\b/gi, '').trim() || 'Unnamed fault';

export const compassName = (azimuth) => COMPASS[Math.round((((azimuth % 360) + 360) % 360) / 22.5) % 16];

function inRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > point.lat !== yj > point.lat && point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * How two plates move relative to each other, taken from the nearest step of their shared
 * boundary. Returns the direction each one heads, or null when no step is within maxKm.
 */
export function plateMotion(point, codes, steps, maxKm = 400) {
  let best = null;
  const frame = makeSection(point, { lat: point.lat, lon: point.lon + 1 });
  for (const [lon, lat, first, second, speed, azimuth] of steps) {
    if (!codes.includes(first) || !codes.includes(second) || first === second) continue;
    const { x, y } = frame.toXY({ lat, lon });
    const distance = Math.hypot(x, y);
    if (distance <= maxKm && (!best || distance < best.distance)) best = { distance, first, second, speed, azimuth };
  }
  if (!best) return null;
  return { speed: best.speed, heading: { [best.first]: best.azimuth, [best.second]: (best.azimuth + 180) % 360 } };
}

/** Name of the tectonic plate containing a point, or null. */
export function plateAt(point, plates) {
  for (const feature of plates) {
    const { type, coordinates } = feature.geometry;
    const polygons = type === 'Polygon' ? [coordinates] : coordinates;
    if (polygons.some(([outer, ...holes]) => inRing(point, outer) && !holes.some((h) => inRing(point, h)))) {
      return feature.properties.PlateName;
    }
  }
  return null;
}

/**
 * Plates met along a cut from -halfWidth to +halfWidth. boundary is the change nearest the
 * fault, or null when the whole cut lies on one plate.
 */
export function plateSplit([a, b], halfWidth, plates, samples = 161) {
  const names = pointsAlong([a, b], samples).map((p) => plateAt(p, plates));
  let boundary = null;
  for (let i = 1; i < names.length; i++) {
    if (!names[i] || !names[i - 1] || names[i] === names[i - 1]) continue;
    const x = -halfWidth + ((i - 0.5) / (samples - 1)) * 2 * halfWidth;
    if (!boundary || Math.abs(x) < Math.abs(boundary.x)) boundary = { x, left: names[i - 1], right: names[i] };
  }
  return { boundary, only: boundary ? null : (names.find(Boolean) ?? null) };
}
