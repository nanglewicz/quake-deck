// Everyday-language descriptions of an earthquake. Effects are typical ones, never a report of what happened.
import { KM_PER_MILE } from './core.mjs';

// Checked from the top: [lowest magnitude, size word, what to say if shallow, what to say if deep].
// Each is one complete verdict, so size and depth never pull in different directions.
const SIZES = [
  [8, 'Great', 'This is a great earthquake that can cause severe damage across a very large area.',
    'This is a great, deep earthquake. It can be felt very far away. Its depth softens the shaking, but damage is still possible.'],
  [7, 'Major', 'This is a major earthquake that can cause serious damage over a wide area.',
    'This is a major, deep earthquake. It can be felt very far away. Its depth softens the shaking, but damage is still possible.'],
  [6, 'Strong', 'This is a strong earthquake that can cause serious damage where many people live.',
    'This is a strong, deep earthquake. It can be felt over a wide area, and its depth makes serious damage less likely.'],
  [5, 'Moderate', 'This is a moderate earthquake that can damage weaker buildings near the epicenter.',
    'This is a moderate, deep earthquake. It may be felt over a wide area and is unlikely to cause damage.'],
  [4, 'Light', 'This is a light earthquake. Damage is usually minor or none.',
    'This is a light, deep earthquake. It may be felt faintly and is very unlikely to cause damage.'],
  [2.5, 'Small', 'This is a small earthquake, unlikely to cause damage.',
    'This is a small, deep earthquake, unlikely to be felt.'],
  [-Infinity, 'Very small', null, 'This is a very small earthquake, usually not felt.'],
];
// Shallow quakes from this magnitude are the ones noticeable aftershocks are expected to follow.
const AFTERSHOCKS_FROM = 5;
// From this depth in kilometers, USGS no longer calls a quake shallow.
const DEEP_KM = 70;

// Judged on the magnitude as displayed, so "4.0" is never called by the size below it.
const sizeOf = (mag) => SIZES.find(([from]) => Math.round(mag * 10) / 10 >= from);
export const sizeWord = (mag) => (mag === null ? 'Unmeasured' : sizeOf(mag)[1]);
const isDeep = (depth) => depth !== null && depth >= DEEP_KM;

/**
 * Expected shaking intensity at a distance along the ground from the epicenter.
 * Atkinson, Worden & Wald (2014) for active regions such as California; it matches the curves USGS publishes there.
 * The published form assumes a 14 km depth. Using the real depth when deeper is this app's adjustment.
 */
export function intensityAt(mag, km, depth) {
  const r = Math.hypot(km, Math.max(14, depth ?? 14));
  const log = Math.log10(r);
  return 0.309 + 1.864 * mag - 1.672 * log - 0.00219 * r + 1.77 * Math.max(0, Math.log10(r / 50)) - 0.383 * mag * log;
}

// Between "felt by a few people at rest" (II) and "felt noticeably indoors" (III).
const FELT = 2.5;

/** How far from the epicenter shaking is likely to be noticed, in km. 0 if hardly anywhere. */
export function feltKm(mag, depth) {
  if (intensityAt(mag, 0, depth) < FELT) return 0;
  let [near, far] = [0, 2000];
  while (far - near > 1) {
    const mid = (near + far) / 2;
    if (intensityAt(mag, mid, depth) >= FELT) near = mid;
    else far = mid;
  }
  return near;
}

// Below this magnitude, how far a shallow quake is felt comes from what the public reported to USGS
// for California quakes (2024-2026), where about 80% of reports came from within these distances.
// The shaking model above puts small quakes far below what people actually notice.
// Checked from the top: [lowest magnitude, miles, km, the sentence around the distance].
const REPORTED = [
  [4, 45, 70, (far) => `It would likely be felt within about ${far} of the epicenter.`],
  [3.5, 30, 50, (far) => `It would likely be felt within about ${far}.`],
  [3, 20, 30, (far) => `It would likely be felt within about ${far}.`],
  [2.5, 10, 15, (far) => `People within about ${far} may feel it.`],
  [2, 5, 10, (far) => `Some people within about ${far} may feel it.`],
];
// From this magnitude the shaking model gives the distance, never less than the largest reported one.
const MODEL_FROM = 4.5;
// From this depth in km the reported distances no longer apply, so none is promised.
const TYPICAL_DEPTH_KM = 20;

/** How far a shallow quake may be felt, as a sentence. null for the very smallest. */
export function feltText(mag, depth, unit) {
  const shown = Math.round(mag * 10) / 10;
  const name = unit === 'mi' ? 'miles' : 'km';
  if (shown >= MODEL_FROM) {
    const [, miles, km] = REPORTED[0];
    const value = Math.max(unit === 'mi' ? miles : km, feltKm(mag, depth) / (unit === 'mi' ? KM_PER_MILE : 1));
    const step = value >= 200 ? 50 : unit === 'mi' ? 5 : 10;
    const rounded = (Math.round(value / step) * step).toLocaleString('en-US');
    return `It would likely be felt within about ${rounded} ${name} of the epicenter.`;
  }
  const row = REPORTED.find(([from]) => shown >= from);
  if (!row) return null;
  if (depth !== null && depth >= TYPICAL_DEPTH_KM) return 'It may be felt.';
  return row[3](`${unit === 'mi' ? row[1] : row[2]} ${name}`);
}

/** The verdict on one quake: its size and likely damage, then how far away it may be felt. */
export function effectText(mag, depth, unit = 'mi') {
  if (mag === null) return 'The size of this earthquake has not been measured yet.';
  if (isDeep(depth)) return sizeOf(mag)[3];
  const felt = feltText(mag, depth, unit);
  if (felt === null) return 'This is a very small earthquake. Most people won’t feel it, though some very close may.';
  // A "very small" quake that some will feel must not also be called usually not felt.
  const verdict = sizeWord(mag) === 'Very small' ? 'This is a very small earthquake, unlikely to cause damage.' : sizeOf(mag)[2];
  return `${verdict} ${felt}`;
}

/** A note about aftershocks for the quakes likely to have them, otherwise an empty string. */
export const aftershockText = (mag, depth) =>
  (mag !== null && Math.round(mag * 10) / 10 >= AFTERSHOCKS_FROM && !isDeep(depth)
    ? 'Aftershocks can follow a quake like this, for days, weeks or longer.'
    : '');

export function distanceText(km, unit) {
  const value = unit === 'mi' ? km / KM_PER_MILE : km;
  const name = unit === 'mi' ? 'mile' : 'km';
  if (value < 1) return `less than 1 ${name}`;
  const rounded = Math.round(value);
  return `${rounded.toLocaleString('en-US')} ${unit === 'mi' && rounded !== 1 ? 'miles' : name}`;
}

/** Where it was, as plain facts: depth, and distance when there is a place to measure from. */
export function whereText({ depth, distanceKm }, unit, from) {
  const deep = depth === null ? null : depth < 1 ? 'It was near ground level' : `It was ${distanceText(depth, unit)} deep`;
  const away = from && distanceKm !== undefined ? `${distanceText(distanceKm, unit)} from ${from}` : null;
  if (deep && away) return `${deep}, with the epicenter ${away}.`;
  if (away) return `The epicenter was ${away}.`;
  return deep ? `${deep}.` : '';
}

export function agoText(time, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60e3);
  if (minutes < 1) return 'Just now';
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** The text sent when sharing. It never includes the sender's location or distance. */
export const shareText = (quake, when) =>
  `${sizeWord(quake.mag)} earthquake${quake.mag === null ? '' : ` (magnitude ${quake.mag.toFixed(1)})`}, ${quake.place}, ${when}.`;
