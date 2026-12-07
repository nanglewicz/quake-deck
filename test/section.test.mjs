import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeSection, faultPortion, faultStretch, distanceAlong, relativeToFault, faultFrame, crossLine, planeDistance, plateSplit, parseTriple, parseDipDirection, faultCrossings, faultShape, sectionDip,
  offsetAtDepth, faultDetails, nearestFault, plateMotion, shortFaultName, slipSense,
} from '../src/js/section-core.mjs';
import { movementMeanings, plainMovement, MOVEMENTS } from '../src/js/terms.mjs';
import { MAJOR_FAULTS, findMajorFault, searchBox, nameSegments } from '../src/js/major-faults.mjs';
import { buildQueryUrl } from '../src/js/core.mjs';
import { projector, recenter, pivotOn, zoomAt, pan, orbit, between } from '../src/js/camera.mjs';
import { existsSync, readFileSync } from 'node:fs';

const near = (actual, expected, tolerance = 0.5) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not near ${expected}`);
// A north-south trace along longitude 0, and a west-to-east slice across it.
const trace = (properties = {}) => ({ properties, geometry: { coordinates: [[0, -0.2], [0, 0], [0, 0.2]] } });
const westEast = makeSection({ lat: 0.05, lon: -0.5 }, { lat: 0.05, lon: 0.5 });

test('slice frame measures along and beside the line', () => {
  near(westEast.length, 111.3);
  near(westEast.azimuth, 90, 0.01);
  const p = westEast.locate({ lat: 0.15, lon: 0 });
  near(p.s, 55.7);
  near(p.d, 11.1);
  const back = westEast.locate(westEast.pointAt(20, -7));
  near(back.s, 20, 1e-6);
  near(back.d, -7, 1e-6);
});

test('slices work across the date line', () => {
  const s = makeSection({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 });
  near(s.length, 111.3);
  near(s.pointAt(s.length * 0.75).lon, -179.75, 1e-6);
});

test('dataset values', () => {
  assert.deepEqual(parseTriple('(30.54,23.16,43.26)'), { best: 30.54, min: 23.16, max: 43.26 });
  assert.deepEqual(parseTriple('(38,,)'), { best: 38, min: null, max: null });
  assert.equal(parseTriple('(,,)'), null);
  assert.equal(parseTriple('A huge range of rates, see Mohadjer (2017)'), null);
  assert.deepEqual(['E', 'SW', '360', 'W, SW', 'VERTICAL', ''].map(parseDipDirection), [90, 225, 0, 270, 'vertical', null]);
});

test('a fault is drawn only when its shape is recorded', () => {
  assert.equal(faultShape({}).drawable, false);
  assert.equal(faultShape({ average_dip: '(45,,)' }).drawable, false);
  assert.equal(faultShape({ average_dip: '(90,,)' }).drawable, true);
  assert.equal(faultShape({ average_dip: '(45,,)', dip_dir: 'E' }).drawable, true);
});

test('crossing, lean and apparent dip', () => {
  const [hit] = faultCrossings(westEast, [trace()]);
  near(hit.s, 55.7);
  near(hit.strike, 0, 0.01);
  const east = faultShape({ average_dip: '(45,,)', dip_dir: 'E' });
  const view = sectionDip(east, hit.strike, 90);
  assert.equal(view.side, 1);
  near(view.apparent(45), 45, 0.01);
  assert.equal(sectionDip(faultShape({ average_dip: '(45,,)', dip_dir: 'W' }), hit.strike, 90).side, -1);
  // Cutting at 45 degrees to the dip direction makes the plane look shallower.
  near(sectionDip(east, hit.strike, 45).apparent(45), 35.26, 0.01);
  near(offsetAtDepth(10, 45), 10, 1e-9);
  assert.equal(offsetAtDepth(10, 90), 0);
});

test('details list only recorded values', () => {
  const rows = Object.fromEntries(faultDetails({ slip_type: 'Dextral', net_slip_rate: '(30.54,23.16,43.26)', catalog_name: 'UCERF3' }));
  assert.equal(rows['Net slip rate'], '30.54 mm/yr (range 23.16–43.26)');
  assert.equal(rows.Catalog, 'UCERF3');
  assert.equal('Dip' in rows, false);
  assert.deepEqual(slipSense('Reverse-Sinistral'), { vertical: 'reverse', lateral: 'left' });
});

const click = { feature: trace(), segment: 1, point: { lat: 0.05, lon: 0 } };

test('selecting part of a fault', () => {
  const part = faultPortion(click, 10);
  near(part.length, 10, 0.01);
  near(part.center.lat, 0.05, 0.001);
  near(distanceAlong(click), 27.6, 0.1);
  near((part.start + part.end) / 2, 27.6, 0.1);
  const dragged = faultStretch(click.feature, 30, 100);
  near(dragged.start, 30, 1e-9);
  near(dragged.end, 44.2);
  // Near an end the stretch slides inward; it never exceeds the trace.
  const end = faultPortion({ feature: trace(), segment: 1, point: { lat: 0.199, lon: 0 } }, 10);
  near(end.length, 10, 0.01);
  near(end.points.at(-1).lat, 0.2, 0.001);
  near(faultPortion(click, 500).length, 44.2);
});

test('positions relative to the fault', () => {
  const { points } = faultPortion(click, 20);
  const west = relativeToFault(points, { lat: 0.05, lon: -0.1 });
  near(west.d, 11.1); // heading north, west is on the left
  near(west.u, 10, 0.1);
  assert.ok(relativeToFault(points, { lat: 0.05, lon: 0.1 }).d < 0);
  assert.equal(relativeToFault(points, { lat: 0.5, lon: 0 }), null);
});

test('the cut runs across the fault toward its dip', () => {
  const frame = faultFrame(faultPortion(click, 20));
  near(frame.strike, 0, 0.01);
  near(frame.heading(null), 90, 0.01);
  near(frame.heading(270), 270, 0.01);
  assert.equal(frame.leftSign(90), -1);
  assert.equal(frame.leftSign(270), 1);
  const [a, b] = crossLine({ lat: 0, lon: 0 }, 90, 25);
  assert.ok(a.lon < 0 && b.lon > 0);
  near(makeSection(a, b).length, 50, 0.01);
});

test('distance to the modeled plane', () => {
  const shape = faultShape({ average_dip: '(45,,)', dip_dir: 'E', lower_seis_depth: '(10,,)' });
  near(planeDistance(5, 5, shape, 1, 20), 0, 1e-9);
  near(planeDistance(0, 10, shape, 1, 20), 7.07, 0.01);
  assert.equal(planeDistance(0, 5, faultShape({}), 1, 20), null);
});

test('plates on each side of the fault', () => {
  const square = (name, west, east) => ({
    properties: { PlateName: name },
    geometry: { type: 'Polygon', coordinates: [[[west, -5], [east, -5], [east, 5], [west, 5], [west, -5]]] },
  });
  const line = crossLine({ lat: 0, lon: 0 }, 90, 50);
  const split = plateSplit(line, 50, [square('West', -5, 0.1), square('East', 0.1, 5)]);
  assert.equal(split.boundary.left, 'West');
  assert.equal(split.boundary.right, 'East');
  near(split.boundary.x, 11.1, 0.5);
  assert.deepEqual(plateSplit(line, 50, [square('Only', -5, 5)]), { boundary: null, only: 'Only' });
});

test('plain-language meanings cover the dataset terms', () => {
  assert.equal(plainMovement('Reverse'), 'pushing together');
  assert.equal(plainMovement('Dextral-Normal'), 'sliding sideways, to the right and pulling apart');
  assert.equal(movementMeanings('Subduction_Thrust')[0].term, 'Subduction Thrust');
  assert.equal(plainMovement(undefined), null);
  const types = ['Normal', 'Reverse', 'Spreading_Ridge', 'Subduction_Thrust', 'Dextral', 'Sinistral', 'Strike-Slip', 'Dextral_Transform',
    'Sinistral_Transform', 'Reverse-Strike-Slip', 'Anticline', 'Dextral-Reverse', 'Normal-Strike-Slip', 'Dextral-Oblique', 'Blind Thrust', 'Syncline'];
  for (const type of types) assert.ok(plainMovement(type), type);
  assert.ok(Object.values(MOVEMENTS).every((m) => m.short && m.long));
});

test('far-side segments are not mistaken for near ones', () => {
  const asia = { properties: {}, geometry: { coordinates: [[101, -1], [103, -1]] } };
  assert.equal(nearestFault({ lat: -1, lon: -78 }, [asia], 100), null);
});

test('a search box stays in one piece across the date line', () => {
  const feature = { properties: {}, geometry: { coordinates: [[178, 52], [-178, 53]] } };
  const box = searchBox([feature], 111);
  assert.ok(box.maxlongitude - box.minlongitude < 10 && box.minlongitude < box.maxlongitude);
  assert.ok(box.minlongitude >= -360 && box.maxlongitude <= 360);
  const url = new URL(buildQueryUrl({ window: { start: 0, end: null }, magnitude: { min: null, max: null }, area: { box } }));
  assert.equal(url.searchParams.get('minlatitude'), String(box.minlatitude));
  assert.equal(url.searchParams.has('maxradiuskm'), false);
});

const dataFile = new URL('../data/faults.geojson', import.meta.url);
test('every major fault is found in the downloaded data', { skip: !existsSync(dataFile) }, () => {
  const { features } = JSON.parse(readFileSync(dataFile, 'utf8'));
  const all = MAJOR_FAULTS.flatMap((g) => g.faults);
  assert.equal(new Set(all.map((f) => f.id)).size, all.length);
  for (const { id, name } of all) {
    const found = features.filter(findMajorFault(id).match);
    const km = found.reduce((s, f) => s + faultStretch(f, 0, 1e5).length, 0);
    console.log(`${name}: ${found.length} segments, ${Math.round(km)} km, ${JSON.stringify(searchBox(found.length ? found : [{ geometry: { coordinates: [[0, 0]] } }], 0))}`);
    assert.ok(found.length > 0 && km > 150, name);
  }
});

test('plates head opposite ways across their boundary', () => {
  const steps = [[-120.4, 35.9, 'NA', 'PA', 45.6, 144], [10, 10, 'NA', 'PA', 1, 1], [-120.4, 35.9, 'NZ', 'SA', 80, 79]];
  const motion = plateMotion({ lat: 36, lon: -120.5 }, ['PA', 'NA'], steps);
  assert.deepEqual(motion, { speed: 45.6, heading: { NA: 144, PA: 324 } });
  assert.equal(plateMotion({ lat: 0, lon: 0 }, ['PA', 'NA'], steps), null);
});

test('map tags use the short fault name', () => {
  assert.equal(shortFaultName('San Andreas (San Gorgonio Pass-Garnet HIll)'), 'San Andreas');
  assert.equal(shortFaultName('Calaveras (No) 2011 CFM'), 'Calaveras');
  assert.equal(shortFaultName('Redondo Canyon alt 1'), 'Redondo Canyon');
  assert.equal(shortFaultName(undefined), 'Unnamed fault');
});

const cam = { yaw: 40, pitch: 25, zoom: 2, x: 120, y: -60, pivot: [1, 2, -3] };
const sameSpot = (a, b) => { near(a.x, b.x, 1e-6); near(a.y, b.y, 1e-6); };

test('moving the pivot never makes the picture jump', () => {
  const points = [[0, 0, 0], [10, -5, -8], [-4, 7, 1]];
  const before = points.map(projector(cam, 800, 400, 5));
  for (const next of [recenter(cam, 5), pivotOn(cam, [10, -5, -8], 5)]) {
    points.map(projector(next, 800, 400, 5)).forEach((p, i) => sameSpot(p, before[i]));
  }
});

test('after moving, rotation spins around the middle of the screen', () => {
  const centred = recenter(cam, 5);
  const turned = orbit(centred, 70, 20);
  sameSpot(projector(turned, 800, 400, 5)(centred.pivot), { x: 400, y: 200 });
});

test('zoom keeps the point under the pointer still, and pitch stays upright', () => {
  const zoomed = zoomAt(cam, 3, 50, 20);
  // A point drawn at the pointer before is still there after, at the new scale.
  const at = [(50 - cam.x) / cam.zoom, (20 - cam.y) / cam.zoom];
  near(zoomed.x + at[0] * zoomed.zoom, 50, 1e-9);
  near(zoomed.y + at[1] * zoomed.zoom, 20, 1e-9);
  assert.equal(zoomAt(cam, 1e6).zoom, 30);
  assert.equal(orbit(cam, 0, 500).pitch, 90);
  assert.equal(orbit(cam, 0, -500).pitch, -90);
  assert.deepEqual([pan(cam, 5, 6).x, pan(cam, 5, 6).y], [125, -54]);
  near(between({ ...cam, yaw: 350 }, { ...cam, yaw: 10 }, 0.5).yaw, 0, 1e-9);
});

test('unnamed segments take their major fault system name', () => {
  const segment = (properties) => ({ properties, geometry: { coordinates: [[-125, 44], [-125, 45]] } });
  const cascadia = segment({ catalog_name: 'Bird 2003', slip_type: 'Subduction_Thrust' });
  const named = segment({ name: 'Own name', catalog_name: 'Bird 2003', slip_type: 'Subduction_Thrust' });
  const other = segment({ catalog_name: 'Other' });
  nameSegments([cascadia, named, other]);
  assert.equal(cascadia.properties.name, 'Cascadia Subduction Zone');
  assert.equal(named.properties.name, 'Own name');
  assert.equal(other.properties.name, undefined);
});
