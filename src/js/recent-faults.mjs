// U.S. faults that moved recently, from the USGS Quaternary Fault and Fold Database.
// faults: [{ n: name, a: age class 0-2, r: slip rate text, s: slip sense, u: report link, g: [[lon, lat, lon, lat, ...]] }]
import { el } from './format.mjs';
import { distanceToLine } from './slab.mjs';

/** Three groups, so the map stays readable. Red is the most recent. */
export const AGES = [
  { color: '#d6291f', label: 'Moved in the last 150 years', short: 'in the last 150 years' },
  { color: '#e07b00', label: 'Moved in the last 15,000 years', short: 'in the last 15,000 years' },
  { color: '#a8870f', label: 'Moved in the last 130,000 years', short: 'in the last 130,000 years' },
];

const SENSES = {
  normal: 'the ground pulls apart and one side drops',
  reverse: 'the ground squeezes and one side rides up',
  thrust: 'the ground squeezes and one side rides up',
  'right lateral': 'the two sides slide past each other',
  'left lateral': 'the two sides slide past each other',
  dextral: 'the two sides slide past each other',
  sinistral: 'the two sides slide past each other',
};

/** "Less than 0.2 mm/yr" as plain words for the card. */
export function slipText(rate) {
  const text = String(rate ?? '').trim();
  if (!text || /insufficient|no data|unspecified|unknown/i.test(text)) return null;
  return text.replace(/mm\/yr/i, 'mm a year');
}

export function senseText(sense) {
  const key = String(sense ?? '').trim().toLowerCase();
  const match = Object.keys(SENSES).find((k) => key.includes(k));
  return match ? SENSES[match] : null;
}

/** The faults whose lines pass within maxKm of a place, nearest first. */
export function faultsNear(faults, at, maxKm) {
  return faults
    .map((fault) => ({ fault, km: Math.min(...fault.g.map((line) => distanceToLine(line, at))) }))
    .filter(({ km }) => km <= maxKm)
    .sort((a, b) => a.km - b.km)
    .map(({ fault }) => fault);
}

/** One short line: when the fault last moved. */
export const lastMoved = (fault) => `Last moved ${AGES[fault.a].short}.`;

/** The rest of what the USGS database says about a fault, as paragraphs for a card. */
export function recentFacts(fault) {
  const parts = [el('p', null, 'Faults that moved this recently can produce earthquakes again.')];
  const rate = slipText(fault.r);
  if (rate) parts.push(el('p', null, `USGS estimate of typical movement: ${rate}.`));
  if (/^https:\/\//.test(fault.u)) {
    const link = el('a', null, 'USGS fault report');
    link.href = fault.u;
    link.target = '_blank';
    link.rel = 'noopener';
    parts.push(link);
  }
  return parts;
}
