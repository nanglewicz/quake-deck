// "What's happening here": a plain summary of recent activity around the searched place.
// It looks at its own fixed periods, so the list's time and magnitude filters cannot hide a large quake.
import { QUERY_URL, parseQuakes, distanceKm } from './core.mjs';

/** The summary covers this far around the place, or less when the search itself is smaller. */
export const NEARBY_KM = 40;
/** Smaller quakes are recorded too unevenly to compare. Both periods use the same minimum. */
export const MIN_MAG = 1;
const MAIN_MAG = 4;
const DAY = 864e5;

/**
 * Sorts recent activity into one of: sequence (after a large quake), cluster, quiet or normal.
 * month holds the last 30 days; yearCount the quakes in the 365 days before that.
 */
export function summarize(month, yearCount, now = Date.now()) {
  const quakes = [...month].sort((a, b) => b.time - a.time);
  const week = quakes.filter((q) => now - q.time <= 7 * DAY);
  const usual = (yearCount * 7) / 365; // in an average week
  const level =
    week.length >= 10 && week.length >= 3 * usual ? 'far more'
    : week.length >= 5 && week.length >= 2 * usual ? 'more'
    : usual >= 4 && week.length < usual / 2 ? 'less'
    : 'usual';
  const main = quakes
    .filter((q) => now - q.time <= 14 * DAY && q.mag !== null && q.mag >= MAIN_MAG)
    .sort((a, b) => b.mag - a.mag)[0];
  const largest = week.reduce((best, q) => ((q.mag ?? -9) > (best?.mag ?? -9) ? q : best), null);
  const base = { level, weekCount: week.length, latest: quakes[0] ?? null, largest };
  if (main) {
    const after = quakes.filter((q) => q.time > main.time);
    // Compare the two halves of the time since the main quake, once there is enough to compare.
    let trend = null;
    if (after.length >= 10 && now - main.time >= DAY / 4) {
      const later = after.filter((q) => q.time > (main.time + now) / 2).length;
      const earlier = after.length - later;
      trend = later < earlier * 0.7 ? 'slowing' : later > earlier * 1.3 ? 'rising' : 'steady';
    }
    return { ...base, kind: 'sequence', main, after: after.length, trend };
  }
  if (level === 'far more') return { ...base, kind: 'cluster' };
  return { ...base, kind: week.length ? 'normal' : 'quiet' };
}

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

export function whenText(time, now = Date.now()) {
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / DAY);
  const date = days === 0 ? 'today' : days === 1 ? 'yesterday' : `on ${day.format(time)}`;
  return `${date} at ${clock.format(time)}`;
}

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/**
 * The words for a summary: a headline, a sentence or two, how it compares with usual,
 * and the one quake worth singling out (with the word for why).
 */
export function activityText(summary, place, within, now = Date.now()) {
  const { kind, level, main, after, trend, weekCount, latest, largest } = summary;
  const compared = {
    'far more': 'Far more active than usual',
    more: 'More active than usual',
    usual: 'About as active as usual',
    less: 'Quieter than usual',
  }[level];
  if (kind === 'sequence') {
    const pace = { slowing: ' They are slowing down.', rising: ' They are becoming more frequent.', steady: ' They are continuing at a similar pace.' }[trend] ?? '';
    return {
      title: `Earthquake near ${place} ${whenText(main.time, now)}`,
      detail: after
        ? `${plural(after, 'smaller quake')} ${after === 1 ? 'has' : 'have'} followed within ${within}.${pace}`
        : `No smaller quakes have been recorded within ${within} since then.`,
      compared, quake: main, role: 'Main quake', action: 'Show the main quake',
    };
  }
  if (kind === 'cluster') {
    return {
      title: `A cluster of quakes near ${place}`,
      detail: `${plural(weekCount, 'quake')} within ${within} in the past week. The largest was ${whenText(largest.time, now)}.`,
      compared, quake: largest, role: 'Largest', action: 'Show the largest',
    };
  }
  if (kind === 'quiet') {
    return {
      title: `Quiet near ${place}`,
      detail: `No quakes of magnitude ${MIN_MAG} or higher have been recorded within ${within} in the past week.`,
      compared: null, quake: null, role: null, action: null,
    };
  }
  return {
    title: level === 'usual' ? `Nothing unusual near ${place}` : level === 'less' ? `A quiet week near ${place}` : `A busier week near ${place}`,
    detail: `${plural(weekCount, 'quake')} within ${within} in the past week. The latest was ${whenText(latest.time, now)}.`,
    compared, quake: latest, role: 'Latest', action: 'Show the latest',
  };
}

export function chanceText(probability) {
  if (probability < 0.01) return 'less than 1%';
  if (probability > 0.99) return 'more than 99%';
  return `${Math.round(probability * 100)}%`;
}

/** The current window of a USGS aftershock forecast, or null if there is none or it has expired. */
export function currentForecast(forecast, now = Date.now()) {
  if (!forecast || !(forecast.expireTime > now)) return null;
  const window = forecast.forecast?.find((w) => w.timeEnd > now);
  const chances = window?.bins
    ?.filter((b) => [3, 4, 5].includes(b.magnitude) && Number.isFinite(b.probability))
    .map((b) => ({ magnitude: b.magnitude, chance: chanceText(b.probability) }));
  return chances?.length ? { issued: forecast.creationTime, until: window.timeEnd, chances } : null;
}

const yearCounts = new Map(); // changes slowly, so asked once per place

/** Asks USGS for what the summary needs. */
export async function loadActivity(area, signal) {
  const radiusKm = Math.min(area.radiusKm, NEARBY_KM);
  const now = Date.now();
  const query = (from, to) => {
    const p = new URLSearchParams({
      format: 'geojson', eventtype: 'earthquake', minmagnitude: String(MIN_MAG),
      latitude: String(area.lat), longitude: String(area.lon), maxradiuskm: String(radiusKm),
      starttime: new Date(now - from * DAY).toISOString(),
    });
    if (to) p.set('endtime', new Date(now - to * DAY).toISOString());
    return p;
  };
  const get = async (url) => {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const key = `${area.lat},${area.lon},${radiusKm}`;
  const recent = query(30);
  recent.set('limit', '20000');
  const [month, year] = await Promise.all([
    get(`${QUERY_URL}?${recent}`),
    yearCounts.get(key) ?? get(`${QUERY_URL.replace(/query$/, 'count')}?${query(395, 30)}`),
  ]);
  yearCounts.set(key, year);
  const quakes = parseQuakes(month);
  for (const quake of quakes) quake.distanceKm = distanceKm(area, quake);
  const summary = summarize(quakes, year.count);
  let forecast = null;
  if (summary.main) {
    // A forecast is extra: without one the rest of the summary still shows.
    try {
      const detail = await get(`${QUERY_URL}?format=geojson&eventid=${encodeURIComponent(summary.main.id)}`);
      const file = detail.properties.products.oaf?.[0]?.contents['forecast.json'];
      if (file) forecast = currentForecast(await get(file.url));
    } catch {
      forecast = null;
    }
  }
  return { summary, forecast, radiusKm };
}
