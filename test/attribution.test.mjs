import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDetail, rankFaults, mechanismFit, senseOfRake } from '../src/js/attribution.mjs';
import { faultPlane, slipVector, faultSurface, distanceToFault } from '../src/js/quake-motion.mjs';

const candidate = (key, distanceKm, strike, dip, rake, dipDirection = (strike + 90) % 360, dipKnown = true) => ({
  key, name: key, distanceKm, dipKnown,
  plane: faultPlane({ strike, dip, dipDirection }),
  vector: rake === null ? null : slipVector(strike, dip, rake, dipDirection),
});

test('a quake right on one fault is likely on it', () => {
  const r = rankFaults([candidate('A', 0.5, 0, 90, 180)]);
  assert.equal(r.label, 'likely');
  assert.equal(r.top.key, 'A');
  assert.ok(Math.abs(r.ranked.reduce((s, e) => s + e.share, r.other) - 1) < 1e-9);
});

test('a quake far from every fault is unattributed', () => {
  const r = rankFaults([candidate('A', 25, 0, 90, 180), candidate('B', 40, 90, 60, 90)]);
  assert.equal(r.label, 'unattributed');
  assert.equal(r.top, null);
});

test('two faults equally near make it only possible', () => {
  const r = rankFaults([candidate('A', 1.5, 0, 90, 180), candidate('B', 1.6, 20, 90, 180)]);
  assert.equal(r.label, 'possible');
});

test('better location accuracy sharpens the attribution', () => {
  const near = [candidate('A', 3, 0, 90, 180)];
  const rough = rankFaults(near, { horizontalError: 8, depthError: 8, planes: null });
  const sharp = rankFaults(near, { horizontalError: 0.5, depthError: 0.8, planes: null });
  assert.ok(rough.ranked[0].share > sharp.ranked[0].share);
});

test('the mechanism picks between faults of equal distance', () => {
  // A strike-slip quake on a north-south plane: dextral.
  const planes = [{ strike: 0, dip: 90, rake: 180 }, { strike: 90, dip: 90, rake: 0 }];
  const r = rankFaults([candidate('thrust', 1, 40, 30, 90), candidate('strike', 1, 0, 90, 180)], { planes, horizontalError: 1, depthError: 2 });
  assert.equal(r.top.key, 'strike');
  assert.ok(r.ranked[0].share > r.ranked[1].share * 3);
});

test('the better of the two nodal planes is the one used', () => {
  const planes = [{ strike: 90, dip: 90, rake: 0 }, { strike: 0, dip: 90, rake: 180 }];
  const fit = mechanismFit(planes, candidate('A', 0, 0, 90, 180));
  assert.equal(fit.plane, 1);
  assert.ok(fit.factor > 0.95);
});

test('the slip is given as the motion of the fault hanging wall, even when the planes lean opposite ways', () => {
  // The fault dips east; the mechanism describes the same plane, so its slip must agree with the fault's own.
  const fault = candidate('A', 0, 0, 60, 90, 90);
  const planes = [{ strike: 0, dip: 60, rake: 90 }, { strike: 180, dip: 30, rake: 90 }];
  const fit = mechanismFit(planes, fault);
  const own = fault.vector.hanging;
  assert.ok(own.reduce((s, v, i) => s + v * fit.slip[i], 0) > 0.95);
});

test('the nodal plane of opposite orientation flips the slip, not the sense of motion', () => {
  // Same physical fault, written with the other strike convention (dips west rather than east).
  const fault = candidate('A', 0, 180, 60, 90, 270);
  const planes = [{ strike: 0, dip: 30, rake: 90 }, { strike: 180, dip: 60, rake: 90 }];
  const fit = mechanismFit(planes, fault);
  assert.equal(fit.plane, 1);
  assert.ok(fit.factor > 0.95);
  assert.ok(fault.vector.hanging.reduce((s, v, i) => s + v * fit.slip[i], 0) > 0.95);
});

test('parseDetail reads nodal planes and location errors', () => {
  const detail = parseDetail({ properties: { products: {
    'moment-tensor': [{ properties: {
      'nodal-plane-1-strike': '317.63', 'nodal-plane-1-dip': '88.71', 'nodal-plane-1-rake': '-179.18',
      'nodal-plane-2-strike': '227.61', 'nodal-plane-2-dip': '89.18', 'nodal-plane-2-rake': '-1.29',
    } }],
    origin: [{ properties: { 'horizontal-error': '5.23', 'vertical-error': '1.784' } }],
  } } });
  assert.equal(detail.kind, 'moment-tensor');
  assert.equal(detail.planes[0].strike, 317.63);
  assert.equal(detail.planes[1].rake, -1.29);
  assert.equal(detail.horizontalError, 5.23);
  assert.equal(detail.depthError, 1.784);
});

test('parseDetail copes with a record that has no mechanism', () => {
  const detail = parseDetail({ properties: { products: { origin: [{ properties: {} }] } } });
  assert.equal(detail.planes, null);
  assert.equal(detail.horizontalError, null);
  assert.deepEqual(parseDetail({}), { planes: null, kind: null, horizontalError: null, depthError: null });
});

test('rakes are named by how the sides move', () => {
  assert.equal(senseOfRake(180), 'right-lateral strike-slip');
  assert.equal(senseOfRake(0), 'left-lateral strike-slip');
  assert.equal(senseOfRake(90), 'reverse (thrust)');
  assert.equal(senseOfRake(-90), 'normal');
  assert.equal(senseOfRake(135), 'reverse with right-lateral motion');
  assert.equal(senseOfRake(NaN), null);
});

test('distance to a fault counts the gap past its end', () => {
  const surface = faultSurface([[0, 0], [0, 10]], 90, 90);
  assert.ok(Math.abs(distanceToFault(surface, [2, 5, -3]) - 2) < 1e-9);
  assert.ok(Math.abs(distanceToFault(surface, [0, 14, -3]) - 4) < 1e-9);
  assert.ok(Math.abs(distanceToFault(surface, [0, -3, -4]) - 3) < 1e-9);
});
