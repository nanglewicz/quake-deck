import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeView, decodeView } from '../src/js/view-link.mjs';

const known = { countries: new Set(['us', 'ca']), faults: new Set(['san-andreas']) };
const base = () => ({
  fault: { id: '', distance: 30, unit: 'mi' },
  postal: { enabled: false, country: 'us', code: '', radius: 250, unit: 'mi' },
  magnitude: { enabled: false, min: '', max: '' },
  time: { enabled: false, preset: '', start: '', end: '', endNow: true },
});

test('a search with no filters makes an empty link, and an empty link is no settings', () => {
  assert.equal(encodeView(base()), '');
  assert.equal(decodeView('', known), null);
  assert.equal(decodeView('?quake=us7000abcd', known), null);
});

test('a postal code search round-trips', () => {
  const f = base();
  Object.assign(f.postal, { enabled: true, code: '94110', radius: 100, unit: 'km' });
  Object.assign(f.magnitude, { enabled: true, min: '4.5' });
  Object.assign(f.time, { enabled: true, preset: '7d' });
  const q = encodeView(f, 'chart');
  const d = decodeView(q, known);
  assert.deepEqual(d.place, { mode: 'place', country: 'us', code: '94110', radius: 100, unit: 'km' });
  assert.equal(d.magMin, 4.5);
  assert.equal(d.magMax, null);
  assert.equal(d.preset, '7d');
  assert.equal(d.view, 'chart');
});

test('a fault search round-trips', () => {
  const f = base();
  Object.assign(f.fault, { id: 'san-andreas', distance: 12, unit: 'km' });
  const d = decodeView(encodeView(f), known);
  assert.deepEqual(d.place, { mode: 'fault', id: 'san-andreas', distance: 12, unit: 'km' });
});

test('a custom range keeps its start and finish', () => {
  const f = base();
  Object.assign(f.time, { enabled: true, preset: 'custom', start: '2026-12-01T08:00', endNow: false, end: '2026-12-03T20:00' });
  const d = decodeView(encodeView(f), known);
  assert.deepEqual([d.preset, d.from, d.to], ['custom', '2026-12-01T08:00', '2026-12-03T20:00']);
  f.time.endNow = true;
  assert.equal(decodeView(encodeView(f), known).to, 'now');
});

test('My location is never put in a link', () => {
  const f = base();
  Object.assign(f.postal, { enabled: true, country: 'here', code: '37.7,-122.4' });
  assert.equal(encodeView(f), '');
});

test('odd values are dropped, not passed on', () => {
  assert.equal(decodeView('?zip=<script>&c=us', known), null);
  assert.equal(decodeView('?zip=94110&c=zz', known), null);
  assert.equal(decodeView('?fault=nope', known), null);
  assert.equal(decodeView('?when=custom', known), null);
  assert.equal(decodeView('?min=abc&max=99', known), null);
  assert.equal(decodeView('?when=forever', known), null);
  assert.equal(decodeView('?zip=94110&r=-5&u=parsec', known).place.radius, 250);
});
