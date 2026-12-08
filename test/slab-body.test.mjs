import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillSlabGrid, slabSolid, clipAbove, depthTicks } from '../src/js/slab-body.mjs';
import { sinkingPlate } from '../src/js/slab.mjs';

// A plate dipping east: depth grows 10 km for each step to the east (first index), constant north.
const grid = (n, f) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => f(i, j)));

test('gaps between contours are joined into one smooth surface', () => {
  const g = grid(10, (i) => (i >= 2 && i <= 8 && i !== 5 ? 20 + 10 * i : null));
  const out = fillSlabGrid(g, 6);
  assert.ok(Math.abs(out[5][5] - 70) < 1, `middle gap ${out[5][5]}`);
  // Carried on past the shallow edge, until it reaches the surface.
  assert.ok(out[1][5] < out[2][5]);
  assert.ok(out[0][5] >= 0);
});

test('the plate stops where it was never measured, along its slope', () => {
  const g = grid(10, (i, j) => (j <= 4 ? 20 + 10 * i : null));
  const out = fillSlabGrid(g, 2);
  // Sideways from the measured part there is nothing to carry on from.
  assert.equal(out[5][5], null);
  assert.equal(out[5][10], null);
  assert.notEqual(out[5][4], null);
});

test('too little data gives no plate', () => {
  assert.equal(fillSlabGrid(grid(4, () => null), 3), null);
});

test('polygons are cut at the floor of the block', () => {
  const tri = [[0, 0, 0], [10, 0, -10], [0, 10, -10]];
  const cut = clipAbove(tri, -5);
  assert.ok(cut.every((p) => p[2] >= -5 - 1e-9));
  assert.equal(clipAbove(tri, 1), null);
});

test('the solid plate stays inside the block, with a cap where the floor cuts it', () => {
  const g = grid(8, (i) => 10 + 10 * i); // 10 km deep at one side, 90 km at the other
  const solid = slabSolid(g, 100, 10, 50);
  assert.ok(solid.faces.length > 0);
  for (const { points } of solid.faces) {
    for (const [e, n, z] of points) {
      assert.ok(Math.abs(e) <= 100 + 1e-6 && Math.abs(n) <= 100 + 1e-6, 'inside the walls');
      assert.ok(z >= -50 - 1e-6, 'above the floor');
    }
  }
  assert.ok(solid.faces.some((f) => f.kind === 'cap'));
  assert.ok(solid.faces.some((f) => f.kind === 'side'));
});

test('a block shallower than the plate shows none of it', () => {
  const solid = slabSolid(grid(6, () => 120), 50, 10, 50);
  assert.equal(solid.faces.length, 0);
});

test('depth ticks land on round numbers', () => {
  assert.deepEqual(depthTicks(250, 'km'), [50, 100, 150, 200, 250]);
  assert.deepEqual(depthTicks(15, 'km'), [5, 10, 15]);
  for (const t of depthTicks(250, 'mi')) assert.equal(t % 5, 0);
  assert.ok(depthTicks(250, 'mi').at(-1) <= 250 / 1.609344);
});

test('a subduction zone is named for the plate that sinks, not the zone', () => {
  assert.equal(sinkingPlate('Cascadia').name, 'Juan de Fuca (Gorda) plate');
  assert.equal(sinkingPlate('Alaska').name, 'Pacific plate');
  assert.equal(sinkingPlate('South America').name, 'Nazca plate');
  assert.equal(sinkingPlate('Central America').name, 'Cocos plate');
  assert.equal(sinkingPlate('Nowhere').name, 'Nowhere plate');
});
