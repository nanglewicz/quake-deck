// Pure logic: time windows, query URLs, parsing, distances and axis ticks.
export const QUERY_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
export const MAX_EVENTS = 20000;

const HOUR = 3600e3;
export const PRESET_HOURS = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };

export function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Time windows for both views. With the time filter off, the map and list show
 * today (since local midnight) and the timeline shows the past 24 hours.
 * end === null means "up to now".
 */
export function timeWindows(time, now = Date.now()) {
  const rel = (start) => ({ start, end: null });
  if (!time.enabled) return { map: rel(startOfDay(now)), chart: rel(now - 24 * HOUR) };
  let win;
  if (time.preset === 'today') {
    win = rel(startOfDay(now));
  } else if (time.preset === 'custom') {
    const start = new Date(time.start).getTime();
    const end = time.endNow ? null : new Date(time.end).getTime();
    if (!Number.isFinite(start) || (end !== null && !Number.isFinite(end))) {
      throw new Error('Enter a date for both the start and the finish.');
    }
    if (start >= (end ?? now)) {
      throw new Error(end === null ? 'The start time must be earlier than now.' : 'The start time must be before the finish time.');
    }
    win = { start, end };
  } else {
    win = rel(now - PRESET_HOURS[time.preset] * HOUR);
  }
  return { map: win, chart: win };
}

/** The smallest window covering both views, so one request serves both. */
export function unionWindow({ map, chart }) {
  return {
    start: Math.min(map.start, chart.start),
    end: map.end === null || chart.end === null ? null : Math.max(map.end, chart.end),
  };
}

export const inWindow = (quake, w) => quake.time >= w.start && (w.end === null || quake.time <= w.end);

const pad = (n) => String(n).padStart(2, '0');

/** A local date as YYYY-MM-DD, the format of a date input. */
export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Joins a date input value and an hour (0-23) into a local date-time string. */
export const localDateHour = (date, hour) => (date ? `${date}T${pad(hour)}:00` : '');

export function parseMagnitude({ enabled, min, max }) {
  if (!enabled) return { min: null, max: null };
  const read = (v) => (String(v).trim() === '' ? null : Number(v));
  const out = { min: read(min), max: read(max) };
  if (Number.isNaN(out.min) || Number.isNaN(out.max)) throw new Error('Magnitude must be a number.');
  if (out.min !== null && out.max !== null && out.min > out.max) {
    throw new Error('Minimum magnitude is larger than the maximum.');
  }
  return out;
}

export function buildQueryUrl({ window, magnitude, area }) {
  const p = new URLSearchParams({
    format: 'geojson',
    eventtype: 'earthquake',
    orderby: 'time',
    limit: String(MAX_EVENTS),
    starttime: new Date(window.start).toISOString(),
  });
  if (window.end !== null) p.set('endtime', new Date(window.end).toISOString());
  if (magnitude.min !== null) p.set('minmagnitude', String(magnitude.min));
  if (magnitude.max !== null) p.set('maxmagnitude', String(magnitude.max));
  if (area?.box) {
    for (const key of ['minlatitude', 'maxlatitude', 'minlongitude', 'maxlongitude']) p.set(key, String(area.box[key]));
  } else if (area) {
    p.set('latitude', String(area.lat));
    p.set('longitude', String(area.lon));
    p.set('maxradiuskm', String(area.radiusKm));
  }
  return `${QUERY_URL}?${p}`;
}

export function parseQuakes(geojson) {
  return geojson.features
    .filter((f) => f.geometry?.coordinates)
    .map((f) => {
      const [lon, lat, depth] = f.geometry.coordinates;
      const p = f.properties;
      return {
        id: f.id,
        mag: typeof p.mag === 'number' ? p.mag : null,
        place: p.place || 'Unnamed location',
        time: p.time,
        url: p.url,
        status: p.status,
        tsunami: p.tsunami === 1,
        lat,
        lon,
        depth: typeof depth === 'number' ? depth : null,
      };
    });
}

export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const KM_PER_MILE = 1.609344;

/** Zippopotam.us only indexes the leading part of Canadian, British and Dutch codes. */
export function normalizePostalCode(country, raw) {
  const code = raw.trim().toUpperCase();
  if (country === 'ca') return code.replace(/\s+/g, '').slice(0, 3);
  if (country === 'gb') return code.includes(' ') ? code.split(/\s+/)[0] : code.length > 4 ? code.slice(0, -3) : code;
  if (country === 'nl') return code.replace(/\s+/g, '').slice(0, 4);
  if (country === 'us') return code.split('-')[0];
  return code;
}

/** Reads the "lat,lon" kept for the device's location, or null. */
export function parsePoint(text) {
  const parts = String(text).split(',');
  const [lat, lon] = parts.map(Number);
  const valid = parts.length === 2 && parts.every((p) => p.trim()) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return valid ? { lat, lon } : null;
}

/** A saved home location read back from storage, or null if it is missing or damaged. */
export function parseHome(text) {
  try {
    const home = JSON.parse(text);
    const valid =
      [home.country, home.code, home.label].every((v) => typeof v === 'string' && v) &&
      (home.unit === 'mi' || home.unit === 'km') &&
      home.radius > 0 && Math.abs(home.lat) <= 90 && Math.abs(home.lon) <= 180;
    return valid ? home : null;
  } catch {
    return null;
  }
}

/** Moves the replay clock forward. rate is milliseconds of data per second on screen. */
export const advance = (time, seconds, rate, end) => Math.min(end, time + seconds * rate);

/** How many of the ascending times are at or before t. */
export function countUpTo(times, t) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Opacity of a replayed dot: bright when new, then fading to a faint trace. */
export const fadeAlpha = (age, trail) => 0.95 - 0.7 * Math.min(1, Math.max(0, age / trail));

/** Opacity of a replayed magnitude label: it fades out completely over the trail. */
export const labelAlpha = (age, trail) => 1 - Math.min(1, Math.max(0, age / trail));

/** Describes the replay speed, e.g. "1 sec = 48 min". */
export function rateText(rate) {
  const seconds = rate / 1000;
  const [size, unit] = seconds >= 86400 ? [86400, 'days'] : seconds >= 3600 ? [3600, 'hr'] : seconds >= 60 ? [60, 'min'] : [1, 'sec'];
  const value = +(seconds / size).toFixed(1);
  return `1 sec = ${value} ${unit === 'days' && value === 1 ? 'day' : unit}`;
}

/** Dot radius in pixels, shared by the map and the Underground view. */
export const quakeRadius = (mag) => Math.max(3, 2.5 + Math.max(0, mag ?? 0) ** 1.6 * 0.9);
/** Portion of the replayed range over which a dot fades. */
export const TRAIL_SHARE = 1 / 8;
/** Magnitudes greater than this are labeled. */
export const LABEL_ABOVE = 3.7;

/** Depth classes used for color on both the map and the timeline. */
export function depthClass(depth) {
  if (depth === null || depth < 70) return 0;
  return depth < 300 ? 1 : 2;
}

export function linearTicks(lo, hi, maxTicks = 8) {
  const step = [0.1, 0.2, 0.5, 1, 2, 5].find((s) => (hi - lo) / s <= maxTicks) ?? 10;
  const ticks = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + 1e-9; i++) ticks.push(+(i * step).toFixed(2));
  return ticks;
}

const MINUTE_STEPS = [1, 2, 5, 10, 15, 30];
const HOUR_STEPS = [1, 2, 3, 4, 6, 12];
const DAY_STEPS = [1, 2, 5, 7, 14, 30, 60, 90, 180, 365, 730, 1825, 3650];

/** Ticks aligned to local clock time (and local midnight), DST safe. */
export function timeTicks(start, end, maxTicks = 8) {
  const span = end - start;
  const fits = (ms) => span / ms <= maxTicks;
  const minutes = MINUTE_STEPS.find((m) => fits(m * 60e3));
  const hours = minutes ? null : HOUR_STEPS.find((h) => fits(h * HOUR));
  const days = minutes || hours ? null : (DAY_STEPS.find((d) => fits(d * 24 * HOUR)) ?? Math.ceil(span / (24 * HOUR) / maxTicks));
  const d = new Date(start);
  if (minutes) d.setMinutes(Math.floor(d.getMinutes() / minutes) * minutes, 0, 0);
  else if (hours) d.setHours(Math.floor(d.getHours() / hours) * hours, 0, 0, 0);
  else d.setHours(0, 0, 0, 0);
  const ticks = [];
  while (d.getTime() <= end) {
    if (d.getTime() >= start) ticks.push(d.getTime());
    const before = d.getTime();
    if (minutes) d.setTime(before + minutes * 60e3);
    else if (hours) {
      d.setHours(d.getHours() + hours);
      // Re-align after a daylight saving change.
      d.setHours(Math.floor(d.getHours() / hours) * hours);
      if (d.getTime() <= before) d.setTime(before + hours * HOUR);
    } else d.setDate(d.getDate() + days);
  }
  return { ticks, unit: minutes ? 'minute' : hours ? 'hour' : 'day' };
}

// ---- EMSC (Euro-Mediterranean Seismological Centre): a second source for earthquakes ----

export const EMSC_URL = 'https://www.seismicportal.eu/fdsnws/event/1/query';
const KM_PER_DEGREE = 111.195;

/** The same search as buildQueryUrl, asked of EMSC. Its radius is in degrees. */
export function buildEmscUrl({ window, magnitude, area }) {
  const p = new URLSearchParams({
    format: 'json',
    orderby: 'time',
    limit: String(MAX_EVENTS),
    starttime: new Date(window.start).toISOString(),
  });
  if (window.end !== null) p.set('endtime', new Date(window.end).toISOString());
  if (magnitude.min !== null) p.set('minmag', String(magnitude.min));
  if (magnitude.max !== null) p.set('maxmag', String(magnitude.max));
  if (area?.box) {
    p.set('minlat', String(area.box.minlatitude));
    p.set('maxlat', String(area.box.maxlatitude));
    p.set('minlon', String(area.box.minlongitude));
    p.set('maxlon', String(area.box.maxlongitude));
  } else if (area) {
    p.set('lat', String(area.lat));
    p.set('lon', String(area.lon));
    p.set('maxradius', String(+(area.radiusKm / KM_PER_DEGREE).toFixed(4)));
  }
  return `${EMSC_URL}?${p}`;
}

/** EMSC names regions in capitals, such as "SOUTHERN CALIFORNIA". */
export const titleCase = (text) => String(text ?? '').toLowerCase().replace(/(^|[\s(\-/])([a-zà-ÿ])/g, (_, a, b) => a + b.toUpperCase());

/** EMSC events in the same shape as USGS ones, marked with their source. */
export function parseEmsc(geojson) {
  return (geojson.features ?? [])
    .filter((f) => f.properties && f.properties.evtype === 'ke' && Number.isFinite(f.properties.lat) && Number.isFinite(f.properties.lon))
    .map((f) => {
      const p = f.properties;
      return {
        id: `emsc:${p.unid ?? f.id}`,
        mag: typeof p.mag === 'number' ? p.mag : null,
        place: p.flynn_region ? titleCase(p.flynn_region) : 'Unnamed location',
        time: Date.parse(p.time),
        url: `https://www.emsc-csem.org/Earthquake_information/earthquake.php?id=${encodeURIComponent(p.source_id ?? '')}`,
        status: undefined,
        tsunami: false,
        lat: p.lat,
        lon: p.lon,
        depth: typeof p.depth === 'number' ? Math.abs(p.depth) : null,
        source: 'EMSC',
      };
    })
    .filter((q) => Number.isFinite(q.time));
}

/**
 * USGS and EMSC often report the same earthquake, a little differently. An EMSC event is dropped when
 * a USGS one happened within a minute and 100 km of it with a similar size; the rest are added.
 */
export function mergeQuakes(usgs, emsc) {
  const byTime = [...usgs].sort((a, b) => a.time - b.time);
  const times = byTime.map((q) => q.time);
  const lower = (t) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const same = (e) => {
    for (let i = lower(e.time - 60e3); i < byTime.length && byTime[i].time <= e.time + 60e3; i++) {
      const u = byTime[i];
      const close = distanceKm(u, e) <= 100;
      const alike = u.mag === null || e.mag === null || Math.abs(u.mag - e.mag) <= 1;
      if (close && alike) return true;
    }
    return false;
  };
  return [...usgs, ...emsc.filter((e) => !same(e))];
}
