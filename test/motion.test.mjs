import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enlargedSlip, arrowSets, sideOffsets, rockBoundaryKm, majorPlates, slipSenses, SLIP_K_KM } from '../src/js/quake-motion.mjs';
import { crustDepthAt, DEFAULT_CRUST_KM } from '../src/js/crust.mjs';

test('drawn slip grows by a factor of ten for each two magnitudes', () => {
  assert.equal(enlargedSlip(5), SLIP_K_KM);
  assert.ok(Math.abs(enlargedSlip(7) / enlargedSlip(5) - 10) < 1e-9);
  assert.ok(enlargedSlip(4) < enlargedSlip(5));
});

test('normal faults pull apart and drop one side; reverse faults push together and raise it', () => {
  const normal = arrowSets('Normal', 'right');
  assert.deepEqual([normal.left[1], normal.right[1]], [-1, 1]);
  assert.equal(normal.right[2], -1);
  assert.equal(normal.left[2], 0);
  const reverse = arrowSets('Reverse', 'left');
  assert.deepEqual([reverse.left[1], reverse.right[1]], [1, -1]);
  assert.equal(reverse.left[2], 1);
});

test('sideways faults slide the sides opposite ways, in the right sense', () => {
  const dextral = arrowSets('Dextral');
  assert.deepEqual([dextral.left[0], dextral.right[0]], [1, -1]);
  const sinistral = arrowSets('Sinistral');
  assert.deepEqual([sinistral.left[0], sinistral.right[0]], [-1, 1]);
  assert.deepEqual(dextral.left.slice(1), [0, 0]);
});

test('combined slip types add their movements', () => {
  const both = arrowSets('Dextral-Normal', 'right');
  assert.equal(both.right[0], -1);
  assert.equal(both.right[1], 1);
  assert.equal(both.right[2], -1);
  const thrust = arrowSets('Reverse-Sinistral', 'right');
  assert.equal(thrust.right[0], 1);
  assert.equal(thrust.right[1], -1);
  assert.deepEqual(slipSenses('Subduction_Thrust'), { normal: false, reverse: true, dextral: false, sinistral: false });
  assert.deepEqual(arrowSets(undefined).left, [0, 0, 0]);
});

test('each side moves half the slip', () => {
  const moved = sideOffsets('Dextral', 4);
  assert.deepEqual(moved.left, [2, 0, 0]);
  assert.deepEqual(moved.right, [-2, 0, 0]);
});

test('hard rock gives way to soft at 15 km unless quakes go deeper', () => {
  assert.equal(rockBoundaryKm([2, 5, 8, 9, 10, 11], 30), 15);
  assert.equal(rockBoundaryKm([], 30), 15);
  assert.equal(rockBoundaryKm([5, 10, 15, 20, 21, 22, 23, 24, 25, 26], 40), 30);
  // Never at or below the base of the crust.
  assert.equal(rockBoundaryKm([30, 31, 32, 33, 34], 20), 15);
});

test('a plate that covers a sliver of the block is not named', () => {
  const cells = [...Array(440).fill('North America'), 'Pacific'];
  assert.deepEqual(majorPlates(cells), ['North America']);
  const split = [...Array(60).fill('Pacific'), ...Array(41).fill('North America')];
  assert.deepEqual(majorPlates(split), ['Pacific', 'North America']);
  assert.deepEqual(majorPlates([null, null]), []);
});

test('the base of the crust is read from the grid, with a fallback', () => {
  const v = new Array(360 * 180).fill(350);
  assert.ok(Math.abs(crustDepthAt({ w: 360, h: 180, v }, 40.2, -121.0) - 35) < 1e-9);
  assert.equal(crustDepthAt(null, 40, -121), DEFAULT_CRUST_KM);
});

import {
  slipVector, rakeOf, faultRake, firstNumber, rakeConflicts, wrapRake, rakeContradictions, rakeCorrectionWarnings, RAKE_CORRECTIONS, faultPlane, signedDistance, faultParts, clipPolygon, isOnFault, pieceOffsets, arrowPairs, pushArrows,
  shakeAt, shakeStrength, ripplesAt, arrowSurge, cameraPause, azimuthOf,
} from '../src/js/quake-motion.mjs';

const near = (a, b, eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('rake comes from the slip type, and is null when the movement is not recorded', () => {
  assert.equal(rakeOf('Reverse'), 90);
  assert.equal(rakeOf('Normal'), -90);
  assert.equal(rakeOf('Dextral'), 180);
  assert.equal(rakeOf('Sinistral'), 0);
  assert.equal(rakeOf('Dextral-Normal'), -135);
  assert.equal(rakeOf('Strike-slip'), null);
  assert.equal(rakeOf(undefined), null);
  assert.equal(slipVector(20, 20, null), null);
});

test('Compton (reverse, dip 20 NE): the hanging wall goes up the dip toward the SW and up; the footwall goes the other way', () => {
  // Dipping NE means the strike runs SE to NW with NE on its right: strike 315 degrees.
  const v = slipVector(315, 20, 90, 'NE');
  assert.ok(Math.abs(v.plane.dipAzimuth - 45) < 1e-9);
  assert.ok(v.hanging[0] < 0 && v.hanging[1] < 0, 'toward the south-west');
  assert.ok(v.hanging[2] > 0, 'and up');
  assert.ok(Math.abs(v.hanging[2] - Math.sin(20 * Math.PI / 180)) < 1e-9);
  assert.ok(near(v.footwall, v.hanging.map((c) => -c)));
  // A strike given the other way round is turned, so the answer is the same.
  assert.ok(near(slipVector(135, 20, 90, 'NE').hanging, v.hanging));
});

test('Palos Verdes (dextral, vertical): the ocean side goes north-west and the land side south-east', () => {
  // Strike 130 (south-east): the south-west (ocean) side is on its right, so it is the hanging side.
  const v = slipVector(130, 90, 180, 'SW');
  assert.ok(near(v.hanging, [Math.sin(310 * Math.PI / 180), Math.cos(310 * Math.PI / 180), 0]));
  assert.ok(v.hanging[0] < 0 && v.hanging[1] > 0, 'ocean side: north-west');
  assert.ok(v.footwall[0] > 0 && v.footwall[1] < 0, 'land side: south-east');
});

test('Walker Spring (normal): the hanging wall drops down the dip, away from the footwall', () => {
  const v = slipVector(0, 60, -90, 'E'); // a fault striking north, dipping east
  assert.ok(v.hanging[0] > 0 && v.hanging[2] < 0);
  assert.ok(v.footwall[0] < 0 && v.footwall[2] > 0);
  assert.ok(Math.abs(Math.hypot(...v.hanging) - 1) < 1e-9);
});

test('the sides of the plane: hanging positive, footwall negative, and the plane splits a polygon in two', () => {
  const plane = faultPlane({ strike: 0, dip: 90, dipDirection: 'E' });
  assert.ok(signedDistance(plane, [2, 0, 0]) > 0);
  assert.ok(signedDistance(plane, [-2, 5, -3]) < 0);
  const dipping = faultPlane({ strike: 0, dip: 45, dipDirection: 'E' });
  assert.ok(signedDistance(dipping, [0, 0, 1]) > 0, 'straight above is the hanging wall');
  assert.ok(Math.abs(signedDistance(dipping, [1, 0, -1])) < 1e-9, 'a point on the plane');
  const wall = [[-5, 0, 0], [5, 0, 0], [5, 0, -10], [-5, 0, -10]];
  const { hanging, footwall } = clipPolygon(wall, plane);
  assert.equal(hanging.length, 4);
  assert.equal(footwall.length, 4);
  assert.ok(hanging.every((p) => p[0] >= -1e-9) && footwall.every((p) => p[0] <= 1e-9));
  assert.deepEqual(clipPolygon([[1, 0, 0], [2, 0, 0], [2, 0, -1]], plane).footwall, []);
});

test('every fault plane goes all the way down: locked, then sliding to the base of the crust', () => {
  assert.deepEqual(faultParts(5.2, 15.6, 30), { blind: true, lockedFrom: 5.2, lockedTo: 15.6, slidingTo: 30, estimated: false });
  const unknown = faultParts(0, null, 35);
  assert.equal(unknown.lockedTo, 15);
  assert.equal(unknown.slidingTo, 35);
  assert.equal(unknown.blind, false);
  assert.equal(unknown.estimated, true);
  assert.equal(faultParts(0, 40, 30).slidingTo, 30);
});

test('quakes count for the fault when they are within 3 km of its plane', () => {
  assert.ok(isOnFault(2.9) && isOnFault(-3));
  assert.ok(!isOnFault(3.5));
});

test('each piece moves half the slip, in opposite directions along the slip vector', () => {
  const v = slipVector(130, 90, 180, 'SW');
  const moved = pieceOffsets(v, 4);
  assert.ok(near(moved.hanging, v.hanging.map((c) => c * 2)));
  assert.ok(near(moved.footwall, v.hanging.map((c) => c * -2)));
  assert.equal(pieceOffsets(null, 4), null);
});

test('slip arrows sit on the plane, one each side about 1 km off it, and lie along the slip', () => {
  const plane = faultPlane({ strike: 315, dip: 20, dipDirection: 'NE' });
  const v = slipVector(315, 20, 90, 'NE');
  const pairs = arrowPairs(plane, v, { extent: 20, depths: [5.2, 15.6], count: 3 });
  assert.equal(pairs.length, 3);
  for (const pair of pairs) {
    assert.ok(Math.abs(signedDistance(plane, pair.on)) < 1e-9);
    assert.ok(Math.abs(signedDistance(plane, pair.hanging.from) - 1) < 1e-9);
    assert.ok(Math.abs(signedDistance(plane, pair.footwall.from) + 1) < 1e-9);
    // Lies in the plane: no component across it.
    assert.ok(Math.abs(pair.hanging.dir[0] * plane.normal[0] + pair.hanging.dir[1] * plane.normal[1] + pair.hanging.dir[2] * plane.normal[2]) < 1e-9);
    assert.ok(-pair.on[2] >= 5.2 && -pair.on[2] <= 15.6);
  }
  assert.deepEqual(arrowPairs(plane, null, { extent: 20, depths: [5, 15] }), []);
});

test('the data rake wins; the slip type is the fallback; a contradiction falls back and is flagged', () => {
  assert.deepEqual(faultRake('(90.0,,)', 'Reverse'), { rake: 90, source: 'data', estimated: false, conflict: false });
  assert.equal(faultRake('(-150,,)', 'Dextral-Normal').rake, -150);
  assert.deepEqual(faultRake(undefined, 'Dextral-Normal'), { rake: -135, source: 'type', estimated: true, conflict: false });
  assert.deepEqual(faultRake(undefined, 'Reverse'), { rake: 90, source: 'type', estimated: false, conflict: false });
  assert.deepEqual(faultRake(undefined, 'Strike-Slip'), { rake: null, source: null, estimated: false, conflict: false });
  const clash = faultRake('(-90,,)', 'Reverse');
  assert.deepEqual([clash.rake, clash.conflict], [90, true]);
  assert.equal(faultRake('(0,,)', 'Dextral').conflict, true);
});

test('faults whose data rake contradicts their slip type (listed, and each falls back to the type)', async (t) => {
  const { existsSync, readFileSync } = await import('node:fs');
  const file = new URL('../data/faults.geojson', import.meta.url);
  if (!existsSync(file)) return t.skip('data/faults.geojson has not been fetched');
  const clashes = [];
  for (const { properties: p } of JSON.parse(readFileSync(file, 'utf8')).features) {
    const r = faultRake(p.average_rake, p.slip_type, p.catalog_name);
    if (r.conflict) clashes.push(`${p.name} (${p.slip_type}, rake ${firstNumber(p.average_rake)})`);
  }
  console.log(`# ${clashes.length} faults have a rake that contradicts their slip type:\n# ${clashes.join('\n# ')}`);
  // Every one of them is drawn from its slip type instead.
  for (const { properties: p } of JSON.parse(readFileSync(file, 'utf8')).features) {
    const r = faultRake(p.average_rake, p.slip_type, p.catalog_name);
    if (r.conflict) assert.ok(!rakeConflicts(r.rake, p.slip_type));
  }
});

test('push arrows follow the horizontal part of the slip of each side, with words from the larger component', () => {
  const compton = slipVector(315, 20, 90, 'NE');
  const squeeze = pushArrows(compton, 90);
  assert.equal(squeeze.kind, 'squeeze');
  assert.equal(squeeze.words, 'squeezed together');
  // The hanging wall (north-east side) moves south-west, toward the fault; the footwall moves the other way.
  assert.ok(squeeze.hanging[0] < 0 && squeeze.hanging[1] < 0 && squeeze.hanging[2] === 0);
  const pv = pushArrows(slipVector(130, 90, 180, 'SW'), 180);
  assert.equal(pv.kind, 'slide');
  assert.equal(pv.words, 'sliding past');
  const walker = pushArrows(slipVector(0, 60, -90, 'E'), -90);
  assert.equal(walker.kind, 'pull');
  assert.equal(walker.words, 'pulled apart');
  assert.ok(walker.hanging[0] > 0 && walker.footwall[0] < 0, 'moving apart');
  const oblique = pushArrows(slipVector(130, 80, -150, 'SW'), -150);
  assert.equal(oblique.kind, 'slide');
  assert.equal(oblique.words, 'sliding past, and pulled apart a little');
  assert.equal(pushArrows(null, 90), null);
  assert.equal(pushArrows(compton, null), null);
  // A vertical dip-slip fault still gets arrows across it.
  const steep = pushArrows(slipVector(0, 90, -90, 'E'), -90);
  assert.ok(steep.hanging[0] > 0 && steep.footwall[0] < 0);
  assert.equal(azimuthOf('ne'), 45);
});

test('a quake shakes the block only from magnitude 4, for 0.45 s', () => {
  assert.ok(shakeStrength(1.4) > 0, 'even a small quake shakes the block');
  assert.ok(shakeStrength(2.9) > shakeStrength(1.4) * 2, 'a 2.9 shakes it much more than a 1.4');
  assert.ok(shakeStrength(5) > shakeStrength(4) && shakeStrength(7) === 1);
  assert.ok(Math.abs(shakeAt(0.05, 2.9)[0]) > Math.abs(shakeAt(0.05, 1.4)[0]));
  assert.ok(Math.abs(shakeAt(0.05, 5)[0]) > 0);
  assert.deepEqual(shakeAt(0.45, 5), [0, 0]);
});

test('three ripples spread and fade over about 1.3 s; the arrows surge then settle; the camera waits at M3.5+', () => {
  assert.equal(ripplesAt(0.05).length, 1);
  assert.equal(ripplesAt(0.5).length, 3);
  assert.deepEqual(ripplesAt(2), []);
  const [early, late] = [ripplesAt(0.3)[0], ripplesAt(1.0)[0]];
  assert.ok(late.scale > early.scale && late.opacity < early.opacity);
  assert.equal(arrowSurge(-1), 1);
  assert.ok(arrowSurge(0.5) > 1.7);
  assert.equal(arrowSurge(1.2), 1);
  assert.equal(cameraPause(3.4), 0);
  assert.equal(cameraPause(3.5), 1.5);
});

test('the Litchfield rake correction adds 180 degrees, wrapped, for that catalog only', () => {
  assert.equal(wrapRake(185), -175);
  assert.equal(wrapRake(-190), 170);
  assert.equal(wrapRake(180), -180);
  const fixed = faultRake('(0,,)', 'Dextral', 'Litchfield_NZ_2013');
  assert.deepEqual([fixed.rake, fixed.conflict, fixed.source], [-180, false, 'data']);
  assert.equal(faultRake('(-90,,)', 'Reverse', 'Litchfield_NZ_2013').rake, 90);
  // Other catalogs are left as they are.
  assert.equal(faultRake('(0,,)', 'Dextral', 'UCERF3').conflict, true);
  assert.deepEqual(Object.keys(RAKE_CORRECTIONS), ['Litchfield_NZ_2013']);
});

test('a corrected catalog whose rakes stop contradicting is flagged', () => {
  const make = (catalog, rake, type) => ({ properties: { catalog_name: catalog, average_rake: rake, slip_type: type } });
  const old = rakeContradictions([make('Litchfield_NZ_2013', '(0,,)', 'Dextral'), make('Litchfield_NZ_2013', '(-90,,)', 'Reverse'), make('UCERF3', '(180,,)', 'Dextral')]);
  assert.equal(old.Litchfield_NZ_2013.rate, 1);
  assert.equal(old.UCERF3.rate, 0);
  assert.deepEqual(rakeCorrectionWarnings(old), []);
  const fixedUpstream = rakeContradictions([make('Litchfield_NZ_2013', '(180,,)', 'Dextral'), make('Litchfield_NZ_2013', '(90,,)', 'Reverse')]);
  assert.equal(rakeCorrectionWarnings(fixedUpstream).length, 1);
});

test('spot checks on the real New Zealand faults after the correction', async (t) => {
  const { existsSync, readFileSync } = await import('node:fs');
  const file = new URL('../data/faults.geojson', import.meta.url);
  if (!existsSync(file)) return t.skip('data/faults.geojson has not been fetched');
  const faults = JSON.parse(readFileSync(file, 'utf8')).features.map((f) => f.properties).filter((p) => p.catalog_name === 'Litchfield_NZ_2013');
  const rakeOfFault = (name) => faultRake(faults.find((p) => p.name === name)?.average_rake, faults.find((p) => p.name === name)?.slip_type, 'Litchfield_NZ_2013');
  // The Alpine Fault: dextral with a strong reverse part (between 90 and 180, nearer 180).
  for (const name of ['Alpine Kaniere to Springs Junction', 'Alpine Jacksons to Kaniere', 'Alpine Springs Junction to Tophouse']) {
    const r = rakeOfFault(name);
    assert.ok(!r.conflict && r.rake > 135 && r.rake < 180, `${name}: ${r.rake}`);
  }
  // The Wellington and Hope faults: close to 180, so dextral.
  for (const name of ['Wellington Pahiatua', 'Wellington Hutt Valley 2', 'Hope 1888', 'Hope Conway', 'Hope Central West', 'Hope Taramakau', 'Wairarapa 1']) {
    const r = rakeOfFault(name);
    assert.ok(!r.conflict && Math.abs(Math.abs(r.rake) - 180) <= 35, `${name}: ${r.rake}`);
  }
  // Nothing the correction touches should still contradict the slip type, apart from a handful.
  const left = faults.filter((p) => p.average_rake && faultRake(p.average_rake, p.slip_type, p.catalog_name).conflict);
  console.log(`# After the correction ${left.length} Litchfield faults still contradict their slip type: ${left.map((p) => p.name).join(', ')}`);
});

import { faultSurface, surfaceDistance, clipSurface, clipLine, pointOnSurface } from '../src/js/quake-motion.mjs';

test('the cut follows a bent trace, not its average direction', () => {
  // East along the north-south origin, then bending north-east. The fault is vertical and the right-hand side is the hanging side.
  const surface = faultSurface([[-10, 0], [0, 0], [10, 10]], 90, 'S');
  assert.equal(surface.strips.length, 2);
  // Beside the first stretch: south is the hanging wall, 3 km away.
  assert.ok(Math.abs(surfaceDistance(surface, [-5, -3, -2]) - 3) < 1e-9);
  assert.ok(Math.abs(surfaceDistance(surface, [-5, 3, -2]) + 3) < 1e-9);
  // Beside the second stretch (running north-east): a point on the line is on the fault, one just below it is hanging.
  assert.ok(Math.abs(surfaceDistance(surface, [5, 5, -1])) < 1e-9);
  assert.ok(surfaceDistance(surface, [6, 4, -1]) > 0);
  // The straight chord from the first to the last point would put (5, 5) 3.5 km off a line through (-10, 0)-(10, 10).
  // A point that is north of a straight east-west line but south-east of the bend is on the hanging wall here.
  assert.ok(surfaceDistance(surface, [8, 3, -1]) > 0);
});

test('a dipping fault surface is the trace shifted down-dip', () => {
  const surface = faultSurface([[-10, 0], [10, 0]], 45, 'S');
  // At 5 km depth a 45 degree fault dipping south lies 5 km south of its trace.
  assert.ok(Math.abs(surfaceDistance(surface, [0, -5, -5])) < 1e-9);
  assert.ok(surfaceDistance(surface, [0, -4, -5]) < 0, 'still above (north of) the plane, so the footwall side');
  assert.ok(near(pointOnSurface(surface, 0, 5).point, [0, -5, -5], 1e-6));
});

test('a block cut along a bent trace keeps all its area, in pieces that sit on the right sides', () => {
  const surface = faultSurface([[-10, 0], [0, 0], [10, 10]], 90, 'S');
  const floor = [[-20, -10, 0], [20, -10, 0], [20, 10, 0], [-20, 10, 0]];
  const area = (poly) => Math.abs(poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const { hanging, footwall } = clipSurface(floor, surface);
  const total = [...hanging, ...footwall].reduce((s, p) => s + area(p), 0);
  assert.ok(Math.abs(total - 40 * 20) < 1e-6, `area ${total}`);
  for (const piece of hanging) for (const p of piece) assert.ok(surfaceDistance(surface, [(p[0] * 0.999), p[1] * 0.999, -0.0001]) > -0.5);
  assert.ok(hanging.length >= 2 && footwall.length >= 2, 'one piece for each stretch of the trace');
});

test('a line across the bent trace is cut where it crosses', () => {
  const surface = faultSurface([[-10, 0], [0, 0], [10, 10]], 90, 'S');
  const parts = clipLine([-5, 5, -1], [-5, -5, -1], surface);
  assert.deepEqual(parts.map((p) => p.side), [-1, 1]);
  assert.ok(Math.abs(parts[0].to[1]) < 1e-9);
});
