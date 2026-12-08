import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  timeWindows, unionWindow, buildQueryUrl, parseMagnitude, parseQuakes, distanceKm,
  normalizePostalCode, linearTicks, timeTicks, startOfDay, localDate, localDateHour,
  advance, countUpTo, fadeAlpha, labelAlpha, rateText, parseHome, parsePoint,
} from '../src/js/core.mjs';
import { summarize, activityText, currentForecast } from '../src/js/activity.mjs';
import { summaryText, speedText, faultFacts } from '../src/js/simple.mjs';
import { sizeWord, effectText, aftershockText, feltKm, intensityAt, whereText, distanceText, agoText, shareText } from '../src/js/plain.mjs';

test('area summary: aftershocks, clusters, normal and quiet weeks', () => {
  const quake = (hoursAgo, mag) => ({ id: `${hoursAgo}-${mag}`, time: now - hoursAgo * 3600e3, mag });
  const sequence = summarize([quake(40, 5), ...Array.from({ length: 20 }, (_, i) => quake(38 - i * 0.5, 2)), quake(2, 1.5), quake(60, 1.2)], 50, now);
  assert.equal(sequence.kind, 'sequence');
  assert.equal(sequence.after, 21);
  assert.equal(sequence.trend, 'slowing');
  assert.equal(sequence.level, 'far more');
  const said = activityText(sequence, 'Somewhere', '25 miles', now);
  assert.match(said.title, /^Earthquake near Somewhere /);
  assert.match(said.detail, /^21 smaller quakes have followed within 25 miles\. They are slowing down/);
  assert.equal(said.compared, 'Far more active than usual');
  assert.equal(summarize(Array.from({ length: 30 }, (_, i) => quake(i, 2)), 100, now).kind, 'cluster');
  const normal = summarize([quake(5, 1.4), quake(50, 2)], 100, now);
  assert.deepEqual([normal.kind, normal.level], ['normal', 'usual']);
  assert.equal(summarize([], 0, now).kind, 'quiet');
});

test('only a current USGS forecast is shown', () => {
  const forecast = { creationTime: now - 1000, expireTime: now + 1e9, forecast: [
    { timeEnd: now - 1, bins: [{ magnitude: 3, probability: 0.9 }] },
    { timeEnd: now + 1e6, bins: [{ magnitude: 3, probability: 0.6403 }, { magnitude: 5, probability: 0.004 }, { magnitude: 7, probability: 0.1 }] },
  ] };
  assert.deepEqual(currentForecast(forecast, now).chances, [{ magnitude: 3, chance: '64%' }, { magnitude: 5, chance: 'less than 1%' }]);
  assert.equal(currentForecast({ ...forecast, expireTime: now - 1 }, now), null);
  assert.equal(currentForecast(null, now), null);
});

test('simple Underground View wording', () => {
  assert.equal(summaryText(2, 0), '2 earthquakes in this picture. None were close to the fault.');
  assert.equal(summaryText(1, 1), '1 earthquake in this picture. It was close to the fault.');
  assert.equal(summaryText(5, 1), '5 earthquakes in this picture. 1 was close to the fault.');
  assert.equal(summaryText(3, null), '3 earthquakes in this picture.');
  assert.equal(speedText(30.5, 'mi'), 'about 1.2 inches a year');
  assert.equal(speedText(30.5, 'km'), 'about 3 cm a year');
  assert.deepEqual(faultFacts({ meanings: [], speed: null, bottom: null, plates: null }, 'mi'), ['How its two sides move is not recorded.']);
});

test('a saved device location is read back only when it is a real position', () => {
  assert.deepEqual(parsePoint('33.89,-118.40'), { lat: 33.89, lon: -118.4 });
  for (const bad of ['', '33.89', '90266', '91,0', 'a,b', ',', '1,2,3']) assert.equal(parsePoint(bad), null);
});

test('plain-language descriptions', () => {
  assert.deepEqual([1.2, 2.5, 3.96, 4, 5.4, 6, 7.1, 8.2, null].map(sizeWord),
    ['Very small', 'Small', 'Light', 'Light', 'Moderate', 'Strong', 'Major', 'Great', 'Unmeasured']);
  assert.equal(effectText(1, 10), 'This is a very small earthquake. Most people won’t feel it, though some very close may.');
  assert.equal(effectText(2.2, 10), 'This is a very small earthquake, unlikely to cause damage. Some people within about 5 miles may feel it.');
  // A magnitude 2.46 that drew over 100 reports: shown as 2.5.
  assert.equal(effectText(2.46, 11), 'This is a small earthquake, unlikely to cause damage. People within about 10 miles may feel it.');
  assert.equal(effectText(3.2, null), 'This is a small earthquake, unlikely to cause damage. It would likely be felt within about 20 miles.');
  assert.match(effectText(3.5, 10, 'km'), /within about 50 km\.$/);
  assert.match(effectText(4.2, 10), /^This is a light earthquake.*within about 45 miles of the epicenter\.$/);
  assert.equal(effectText(2.8, 30), 'This is a small earthquake, unlikely to cause damage. It may be felt.');
  // Larger quakes never claim a shorter distance than smaller ones.
  const miles = (mag) => Number(effectText(mag, 10).match(/about (\d+) miles/)[1]);
  assert.ok(miles(4.5) >= 45 && miles(5.5) > miles(4.5));
  // Close to the curve USGS published for a magnitude 4.41 California quake.
  assert.ok(Math.abs(intensityAt(4.41, 54, 7) - 2.68) < 0.15);
  assert.ok(feltKm(5, 10) > feltKm(4, 10) && feltKm(4, 10) > feltKm(3.5, 10));
  assert.ok(feltKm(4, 60) < feltKm(4, 10));
  assert.match(effectText(3, 150), /small, deep earthquake, unlikely to be felt/);
  assert.match(effectText(6.5, null), /serious damage where/);
  assert.match(aftershockText(4.96, 10), /^Aftershocks/);
  for (const [mag, depth] of [[4.9, 10], [6, 200], [null, 10]]) assert.equal(aftershockText(mag, depth), '');
  assert.equal(whereText({ depth: 9.66, distanceKm: 8.05 }, 'mi', 'your location'), 'It was 6 miles deep, with the epicenter 5 miles from your location.');
  assert.equal(whereText({ depth: -1 }, 'km', null), 'It was near ground level.');
  assert.equal(whereText({ depth: null }, 'km', null), '');
  assert.equal(distanceText(1.609344, 'mi'), '1 mile');
  assert.equal(distanceText(0.4, 'km'), 'less than 1 km');
  assert.equal(agoText(now - 60e3, now), '1 minute ago');
  assert.equal(agoText(now - 3 * 3600e3, now), '3 hours ago');
  assert.equal(shareText({ mag: 3.46, place: 'Somewhere', distanceKm: 5 }, 'today'), 'Small earthquake (magnitude 3.5), Somewhere, today.');
});

test('a saved home is only used when complete', () => {
  const home = { country: 'us', code: '90266', radius: 25, unit: 'mi', label: 'Manhattan Beach, CA', lat: 33.89, lon: -118.4 };
  assert.deepEqual(parseHome(JSON.stringify(home)), home);
  for (const bad of [null, '', 'not json', '{}', JSON.stringify({ ...home, radius: 0 }), JSON.stringify({ ...home, lat: 'x' })]) {
    assert.equal(parseHome(bad), null);
  }
});

const now = new Date(2026, 5, 15, 9, 30).getTime();

test('time filter off: today for the map, past 24 h for the timeline', () => {
  const w = timeWindows({ enabled: false }, now);
  assert.equal(w.map.start, startOfDay(now));
  assert.equal(w.chart.start, now - 864e5);
  assert.deepEqual(unionWindow(w), { start: now - 864e5, end: null });
});

test('custom range applies to both views and is validated', () => {
  const w = timeWindows({ enabled: true, preset: 'custom', start: '2026-06-01T00:00', end: '2026-06-02T00:00' }, now);
  assert.deepEqual(w.map, w.chart);
  assert.equal(w.map.end - w.map.start, 864e5);
  assert.throws(() => timeWindows({ enabled: true, preset: 'custom', start: '2026-06-02T00:00', end: '2026-06-01T00:00' }, now));
  assert.throws(() => timeWindows({ enabled: true, preset: 'custom', start: '', end: '' }, now));
});

test('chosen hours are local, and the finish defaults to now', () => {
  const start = localDateHour('2026-06-15', '6');
  const w = timeWindows({ enabled: true, preset: 'custom', start, end: '', endNow: true }, now);
  assert.deepEqual(w.map, { start: new Date(2026, 5, 15, 6).getTime(), end: null });
  assert.deepEqual(w.map, w.chart);
  assert.throws(() => timeWindows({ enabled: true, preset: 'custom', start: localDateHour('2026-06-15', '10'), endNow: true }, now));
  assert.equal(localDateHour('', '6'), '');
  assert.equal(localDate(now), '2026-06-15');
});

test('magnitude filter', () => {
  assert.deepEqual(parseMagnitude({ enabled: false, min: '5', max: '' }), { min: null, max: null });
  assert.deepEqual(parseMagnitude({ enabled: true, min: '0', max: '' }), { min: 0, max: null });
  assert.throws(() => parseMagnitude({ enabled: true, min: '5', max: '2' }));
});

test('query URL carries only the active filters', () => {
  const bare = new URL(buildQueryUrl({ window: { start: 0, end: null }, magnitude: { min: null, max: null }, area: null }));
  assert.equal(bare.searchParams.get('starttime'), '1970-01-01T00:00:00.000Z');
  for (const key of ['endtime', 'minmagnitude', 'latitude']) assert.equal(bare.searchParams.has(key), false);
  const full = new URL(buildQueryUrl({ window: { start: 0, end: 1000 }, magnitude: { min: 0, max: 4 }, area: { lat: 34, lon: -118, radiusKm: 100 } }));
  assert.equal(full.searchParams.get('minmagnitude'), '0');
  assert.equal(full.searchParams.get('maxradiuskm'), '100');
});

test('parses GeoJSON and keeps null magnitudes', () => {
  const [q] = parseQuakes({ features: [{ id: 'a', properties: { mag: null, place: null, time: 5, tsunami: 0 }, geometry: { coordinates: [-118, 34, 7] } }] });
  assert.equal(q.mag, null);
  assert.equal(q.lat, 34);
  assert.equal(q.lon, -118);
  assert.equal(q.depth, 7);
});

test('distance and postal codes', () => {
  assert.ok(Math.abs(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111.2) < 0.2);
  assert.equal(normalizePostalCode('us', ' 90210-1234 '), '90210');
  assert.equal(normalizePostalCode('ca', 'k1a 0b1'), 'K1A');
  assert.equal(normalizePostalCode('gb', 'SW1A 1AA'), 'SW1A');
  assert.equal(normalizePostalCode('gb', 'sw1a1aa'), 'SW1A');
});

test('replay clock, reveal count, fade and speed text', () => {
  assert.equal(advance(0, 2, 100, 1000), 200);
  assert.equal(advance(900, 2, 100, 1000), 1000);
  assert.deepEqual([0, 1, 5, 9].map((t) => countUpTo([1, 5, 5], t)), [0, 1, 3, 3]);
  assert.ok(fadeAlpha(0, 10) > fadeAlpha(5, 10));
  assert.equal(fadeAlpha(10, 10), fadeAlpha(1000, 10));
  assert.equal(rateText(864e5 / 30), '1 sec = 48 min');
  assert.equal(rateText(1000), '1 sec = 1 sec');
  assert.deepEqual([0, 5, 10, 50].map((age) => labelAlpha(age, 10)), [1, 0.5, 0, 0]);
});

test('axis ticks', () => {
  assert.deepEqual(linearTicks(0, 6, 8), [0, 1, 2, 3, 4, 5, 6]);
  for (const hours of [1, 24, 168, 720, 24 * 3650]) {
    const { ticks } = timeTicks(now - hours * 3600e3, now, 8);
    assert.ok(ticks.length >= 2 && ticks.length <= 10, `${hours} h gave ${ticks.length} ticks`);
    assert.ok(ticks.every((t, i) => i === 0 || t > ticks[i - 1]));
  }
});

import { buildEmscUrl, parseEmsc, mergeQuakes, titleCase } from '../src/js/core.mjs';

test('EMSC search keeps the area, size and times, with the radius in degrees', () => {
  const url = new URL(buildEmscUrl({
    window: { start: Date.UTC(2026, 0, 1), end: null },
    magnitude: { min: 2, max: null },
    area: { lat: 37, lon: -120, radiusKm: 111.195 },
  }));
  assert.equal(url.searchParams.get('minmag'), '2');
  assert.equal(url.searchParams.get('maxradius'), '1');
  assert.equal(url.searchParams.get('lat'), '37');
  assert.equal(url.searchParams.has('maxmag'), false);
});

test('EMSC events become quakes marked with their source, and only real earthquakes are kept', () => {
  const quakes = parseEmsc({ features: [
    { id: 'a', properties: { unid: '20261207_1', source_id: '99', evtype: 'ke', lat: 8.2, lon: -81.9, depth: 2, mag: 4.5, flynn_region: 'SOUTHERN COSTA RICA', time: '2026-12-07T22:45:48.0Z' } },
    { id: 'b', properties: { unid: '20261207_2', source_id: '98', evtype: 'ex', lat: 1, lon: 1, depth: 0, mag: 3, flynn_region: 'X', time: '2026-12-07T22:45:48.0Z' } },
  ] });
  assert.equal(quakes.length, 1);
  assert.equal(quakes[0].source, 'EMSC');
  assert.equal(quakes[0].place, 'Southern Costa Rica');
  assert.equal(quakes[0].id, 'emsc:20261207_1');
  assert.equal(quakes[0].time, Date.UTC(2026, 11, 7, 22, 45, 48));
  assert.equal(titleCase('NEAR COAST OF PERU'), 'Near Coast Of Peru');
});

test('an EMSC event matching a USGS one is dropped, a different one is kept', () => {
  const usgs = [{ id: 'u1', time: 1_000_000, lat: 10, lon: 10, mag: 4.4 }];
  const emsc = [
    { id: 'emsc:1', time: 1_020_000, lat: 10.2, lon: 10.1, mag: 4.5 },
    { id: 'emsc:2', time: 1_020_000, lat: 40, lon: 10, mag: 4.5 },
    { id: 'emsc:3', time: 5_000_000, lat: 10, lon: 10, mag: 4.4 },
  ];
  assert.deepEqual(mergeQuakes(usgs, emsc).map((q) => q.id), ['u1', 'emsc:2', 'emsc:3']);
});
