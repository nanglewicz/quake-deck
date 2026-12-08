import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slabColor, mapContours, slabDepthAt, slabNote, distanceToLine } from '../src/js/slab.mjs';
import { faultsNear, slipText, senseText, AGES } from '../src/js/recent-faults.mjs';

// Two contours running north-south, 0.5 degrees (about 55 km) apart.
const line = (lon, depth) => [0, depth, [lon, -1, lon, -0.5, lon, 0, lon, 0.5, lon, 1]];
const slabs = { regions: ['Testland'], lines: [line(0, 20), line(0.5, 40), line(1, 60)] };

test('plate depth is read between the two nearest contours', () => {
  const half = slabDepthAt(slabs, { lat: 0, lon: 0.25 });
  assert.equal(half.region, 'Testland');
  assert.ok(Math.abs(half.depth - 30) < 1, `got ${half.depth}`);
  assert.ok(Math.abs(slabDepthAt(slabs, { lat: 0, lon: 0.75 }).depth - 50) < 1);
});

test('places off the edge of the plate have no plate depth', () => {
  assert.equal(slabDepthAt(slabs, { lat: 0, lon: -0.2 }), null);
  assert.equal(slabDepthAt(slabs, { lat: 0, lon: 5 }), null);
  assert.equal(slabDepthAt(slabs, { lat: 40, lon: 0.25 }), null);
});

test('a quake is described above, on or inside the sinking plate', () => {
  const at = { lat: 0, lon: 0.25 };
  assert.match(slabNote(slabs, { ...at, depth: 10 }), /above the sinking plate/);
  assert.match(slabNote(slabs, { ...at, depth: 31 }), /where the two plates meet/);
  assert.match(slabNote(slabs, { ...at, depth: 60 }), /inside the plate itself/);
  assert.equal(slabNote(slabs, { ...at, depth: null }), null);
  assert.equal(slabNote(null, { ...at, depth: 10 }), null);
});

test('the map draws every 40 km, and deeper plates are darker', () => {
  assert.deepEqual(mapContours(slabs).map((l) => l[1]), [40]);
  assert.notEqual(slabColor(20), slabColor(200));
});

test('distance to a line is measured to the line, not just its points', () => {
  const km = distanceToLine([0, -1, 0, 1], { lat: 0, lon: 0.1 });
  assert.ok(Math.abs(km - 11.1) < 0.3, `got ${km}`);
});

test('recent faults near a place are found, nearest first', () => {
  const faults = [
    { n: 'Far', a: 2, r: '', s: '', u: '', g: [[0.5, -1, 0.5, 1]] },
    { n: 'Near', a: 0, r: '', s: '', u: '', g: [[0.01, -1, 0.01, 1]] },
  ];
  assert.deepEqual(faultsNear(faults, { lat: 0, lon: 0 }, 100).map((f) => f.n), ['Near', 'Far']);
  assert.deepEqual(faultsNear(faults, { lat: 0, lon: 0 }, 5).map((f) => f.n), ['Near']);
});

test('fault facts are put in plain words', () => {
  assert.equal(slipText('Less than 0.2 mm/yr'), 'Less than 0.2 mm a year');
  assert.equal(slipText(''), null);
  assert.equal(slipText('Insufficient data'), null);
  assert.match(senseText('Normal'), /drops/);
  assert.equal(senseText('Unknown thing'), null);
  assert.equal(AGES.length, 3);
});

import { fillGaps } from '../src/js/slab.mjs';

test('short gaps in a depth line are filled in, long ones are left', () => {
  assert.deepEqual(fillGaps([10, null, null, 40], 5), [10, 20, 30, 40]);
  assert.deepEqual(fillGaps([10, null, null, null, 50], 2), [10, null, null, null, 50]);
  assert.deepEqual(fillGaps([null, 10, 20, null], 5), [null, 10, 20, null]);
});

import { plateShape } from '../src/js/slab.mjs';

test('a sinking plate is described from where it begins to dive', () => {
  // Gets deeper toward the right: 0.5 km of depth for every km across, starting 20 km down at x = 40.
  const points = Array.from({ length: 10 }, (_, i) => [40 + i * 10, 20 + i * 5]);
  const shape = plateShape(points);
  assert.equal(shape.down, 1);
  assert.ok(Math.abs(shape.trench) < 5, `trench at ${shape.trench}`);
  // The same plate seen from the other side dips toward the left.
  const mirrored = plateShape(points.map(([x, d]) => [-x, d]).reverse());
  assert.equal(mirrored.down, -1);
  assert.equal(plateShape([null, [1, 2], null]), null);
});
