// The depth panel: pick a stretch of fault on the map and explore the ground beneath it.
/* global L */
import {
  makeSection, faultPortion, faultStretch, distanceAlong, faultFrame, relativeToFault, crossLine, autoHalfWidth,
  planeDistance, pointsAlong, plateSplit, plateAt, faultCrossings, nearestFault, faultShape, faultDetails,
  offsetAtDepth, sectionDip, compassName, azimuthOf, angleBetween, plateMotion, shortFaultName,
  parseTriple,
} from './section-core.mjs';
import { distanceText } from './plain.mjs';
import { faultFacts, summaryText } from './simple.mjs';
import { createSectionCanvas, NEAR_KM } from './section-draw.mjs';
import { createBlockCanvas } from './section-3d.mjs';
import { movementMeanings, plainMovement, MOVEMENTS, TERMS } from './terms.mjs';
import { el, cssVar, anySignal } from './format.mjs';
import { onThemeChange } from './theme.mjs';

const ELEVATION_URL = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/getSamples';
const SAMPLES = 480;
/** Terrain points along each side of the 3D block. */
const GRID = 31;
// Fingers need a wider target than a mouse pointer.
const PICK_PIXELS = window.matchMedia('(pointer: coarse)').matches ? 18 : 8;
const FIRST_STRETCH_KM = 50;
const MIN_STRETCH_KM = 2;
/** How far to each side of the fault ground can be loaded. */
const MAX_HALF_KM = 600;
const DEEP_KM = 800;
/** The plate outlines are coarse; a boundary this close to the fault is drawn along it. */
const PLATE_SNAP_KM = 30;
const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

async function fetchElevation(wanted, signal) {
  const points = wanted.map((p) => [+wrap(p.lon).toFixed(5), +p.lat.toFixed(5)]);
  const body = new URLSearchParams({
    geometry: JSON.stringify({ points, spatialReference: { wkid: 4326 } }),
    geometryType: 'esriGeometryMultipoint',
    returnFirstValueOnly: 'true',
    f: 'json',
  });
  const res = await fetch(ELEVATION_URL, { method: 'POST', body, signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.samples?.length) throw new Error('No elevation samples');
  const values = new Array(points.length).fill(null);
  for (const sample of data.samples) {
    const value = parseFloat(sample.value);
    if (Number.isFinite(value)) values[sample.locationId] = value;
  }
  return values;
}

export function createSection({ map, elements, setStatus, unit, card }) {
  const { panel, plot, cards, title, note, pickButton, faultsToggle, hint, views, trueScale, closeButton, exaggeration, surfaceToggle, detailsToggle } = elements;
  const leaflet = map.leaflet;
  const flatHost = el('div', 'stack');
  const blockHost = el('div', 'stack');
  blockHost.hidden = true;
  plot.append(flatHost, blockHost);
  const canvas = createSectionCanvas(flatHost, { onView: viewChanged, onPick: pin });
  const block = createBlockCanvas(blockHost, { onView: viewChanged, onPick: pin, nearKm: NEAR_KM });
  let pinned = null; // the open earthquake card

  /** Opens the card for a tapped earthquake beside it, or closes it when called with nothing. */
  function pin(quake, x, y) {
    pinned?.remove();
    pinned = null;
    if (!quake) return;
    pinned = el('div', 'pinned-card');
    const close = el('button', 'close-card', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => pin());
    pinned.append(card(quake), close);
    plot.append(pinned);
    const [w, h] = [pinned.offsetWidth, pinned.offsetHeight];
    // Beside the dot where there is room, always inside the picture.
    const left = x + 16 + w > plot.clientWidth ? x - 16 - w : x + 16;
    pinned.style.left = `${Math.max(8, Math.min(left, plot.clientWidth - w - 8))}px`;
    pinned.style.top = `${Math.max(8, Math.min(y - h / 2, plot.clientHeight - h - 8))}px`;
  }
  const shapes = L.layerGroup().addTo(leaflet);
  leaflet.createPane('selection').style.zIndex = 380;
  const selectionRenderer = L.svg({ pane: 'selection', padding: 0.5 });
  const handles = L.layerGroup().addTo(leaflet);
  const elevations = new Map();
  const hidden = new Set(); // faults switched off in the Underground view

  let quakes = [];
  let mode = 'across';
  let data = null; // { features, plates }
  let selected = null; // the fault and the stretch of it, in km along the trace
  let view = null; // geometry for what is loaded
  let seen = null; // what the picture currently shows
  let ground = null; // the last terrain loaded: { from, to, values }
  let picking = false;
  let request = null;
  let widen = null;
  let visible = true;
  // The simple view is the default; the choice of expert details is remembered.
  try {
    detailsToggle.checked = localStorage.getItem('quakeDeck.details') === 'true';
  } catch {
    // Storage is blocked: start simple.
  }
  const simple = () => !detailsToggle.checked;
  const phoneButton = panel.querySelector('#show-details');
  panel.classList.toggle('simple', simple());
  const isHidden = (feature) => hidden.has(feature);
  let focused = null; // another fault being read about in the simple view, highlighted in the picture

  const syncButton = () => pickButton.setAttribute('aria-pressed', String(picking || Boolean(selected)));

  function setPicking(on) {
    picking = on;
    leaflet.getContainer().classList.toggle('picking', on);
    syncButton();
    hint.hidden = !on;
    hint.textContent = 'Click the part of a fault you want to look beneath';
    if (on) leaflet.closePopup();
  }

  const stretch = () => faultStretch(selected.feature, selected.start, selected.end);

  /** The other faults inside the 3D block, each as the runs of its trace that lie within it. */
  function faultsInBlock(selectedFeature, origin, box) {
    const found = [];
    for (const feature of data.features) {
      if (feature === selectedFeature) continue;
      let run = [];
      const finish = () => {
        if (run.length > 1) found.push({ feature, points: run });
        run = [];
      };
      for (const [lon, lat] of feature.geometry.coordinates) {
        const { x, y } = origin.toXY({ lat, lon });
        if (Math.abs(x) <= box && Math.abs(y) <= box) run.push([x, y]);
        else finish();
      }
      finish();
    }
    return found;
  }

  /** A neighbouring fault for the 3D block: its trace and, when recorded, how it slopes. */
  function neighbour({ feature, points }, depth) {
    const shape = faultShape(feature.properties);
    // Long runs are thinned, keeping both ends.
    const step = Math.max(1, Math.ceil((points.length - 1) / 12));
    const trace = points.filter((_, i) => i % step === 0 || i === points.length - 1);
    const out = { name: feature.properties.name || 'Unnamed fault', movement: feature.properties.slip_type, trace, plane: null };
    const strike = azimuthOf(trace.at(-1)[0] - trace[0][0], trace.at(-1)[1] - trace[0][1]);
    const lean = sectionDip(shape, strike, shape.direction ?? 90);
    if (!lean) return out;
    // The plane slopes at right angles to the trace, on the side the dataset names.
    const toward = [strike + 90, strike - 90].sort(
      (a, b) => angleBetween(a, shape.direction ?? a) - angleBetween(b, shape.direction ?? b),
    )[0] * (Math.PI / 180);
    const top = shape.upper ?? 0;
    const known = shape.lowerBest !== null;
    const bottom = Math.min(depth, known ? shape.lowerBest : top + (depth - top) * 0.35);
    const edge = (down) => {
      const reach = offsetAtDepth(down, shape.dipBest);
      return trace.map(([e, n]) => [e + reach * Math.sin(toward), n + reach * Math.cos(toward), -down]);
    };
    out.plane = { top: edge(top), bottom: edge(bottom), known };
    return out;
  }

  /** Everything that follows from the selected stretch and how much ground is loaded. */
  function buildView() {
    const { feature, half } = selected;
    const shape = faultShape(feature.properties);
    const portion = stretch();
    const frame = faultFrame(portion);
    const heading = frame.heading(shape.direction);
    const box = Math.ceil(Math.max(portion.length / 2, autoHalfWidth(shape)) * 1.2);
    const origin = makeSection(portion.center, { lat: portion.center.lat, lon: portion.center.lon + 1 });
    const cut = crossLine(portion.center, heading, half);
    const section = makeSection(...cut);
    const others = faultCrossings(section, data.features)
      .filter((hit) => hit.feature !== feature)
      .map((hit) => ({ ...hit, x: hit.s - half, shape: faultShape(hit.feature.properties) }));
    return {
      feature, shape, portion, frame, heading, half, cut, others,
      blockFaults: mode === '3d' ? faultsInBlock(feature, origin, box) : [],
      lean: sectionDip(shape, frame.strike, heading),
      split: plateSplit(cut, half, data.plates, 321),
      box, origin,
      // Where terrain is sampled: a line for the 2D cut, a grid for the 3D block.
      samples: mode === '3d'
        ? Array.from({ length: GRID * GRID }, (_, i) => {
          const east = -box + (2 * box * (i % GRID)) / (GRID - 1);
          const north = -box + (2 * box * Math.floor(i / GRID)) / (GRID - 1);
          return origin.pointAt(east, north);
        })
        : pointsAlong(cut, SAMPLES),
    };
  }

  /** Quakes beside the stretch, placed by their distance across the fault. */
  function nearbyQuakes() {
    const { portion, frame, heading, half, shape, lean } = view;
    const sign = frame.leftSign(heading);
    const out = [];
    for (const quake of quakes) {
      if (quake.depth === null) continue;
      const at = relativeToFault(portion.points, quake);
      if (!at || Math.abs(at.d) > half) continue;
      const offset = sign * at.d;
      const fromPlane = planeDistance(offset, quake.depth, shape, lean?.side ?? 1, DEEP_KM);
      out.push({ quake, across: offset, x: offset, fromPlane });
    }
    return out;
  }

  /** Everything the 3D block draws, in km east and north of the middle of the stretch. */
  function blockModel() {
    const { portion, shape, heading, lean, box, origin, feature } = view;
    const local = (p) => {
      const q = origin.toXY(p);
      return [q.x, q.y];
    };
    const inside = ([e, n]) => Math.abs(e) <= box && Math.abs(n) <= box;
    const stretchPoints = pointsAlong(portion.points, 25);
    const quakesIn = [];
    const frame = view.frame;
    const sign = frame.leftSign(heading);
    for (const quake of quakes) {
      if (quake.depth === null) continue;
      const [east, north] = local(quake);
      if (!inside([east, north])) continue;
      const at = relativeToFault(portion.points, quake);
      const fromPlane = at ? planeDistance(sign * at.d, quake.depth, shape, lean?.side ?? 1, DEEP_KM) : null;
      quakesIn.push({ quake, east, north, fromPlane });
    }
    const deepest = Math.max(shape.lowerBest ?? 0, ...quakesIn.map((q) => q.quake.depth));
    const depth = Math.min(DEEP_KM, Math.max(15, Math.ceil((deepest * 1.15) / 5) * 5));
    let plane = null;
    if (lean) {
      // The direction the plane slopes down, the same for the whole stretch.
      const azimuth = ((heading + (lean.side > 0 ? 0 : 180)) * Math.PI) / 180;
      const edge = (down) => stretchPoints.map((p) => {
        const [e, n] = local(p);
        const reach = offsetAtDepth(down, shape.dipBest);
        return [e + reach * Math.sin(azimuth), n + reach * Math.cos(azimuth), -down];
      });
      const known = shape.lowerBest !== null;
      plane = { top: edge(shape.upper ?? 0), bottom: edge(known ? shape.lowerBest : depth), known };
    }
    let terrain = ground?.grid ? ground : ground === null ? null : undefined;
    if (terrain) {
      view.plateCells ??= view.samples.map((p) => plateAt(p, data.plates));
      const first = view.plateCells.find(Boolean);
      const names = [...new Set(view.plateCells.filter(Boolean))].slice(0, 3).map((name) => {
        // Label each plate at the middle of its part of the block.
        const mine = view.plateCells.flatMap((n, i) => (n === name ? [local(view.samples[i])] : []));
        const mean = (k) => mine.reduce((s, p) => s + p[k], 0) / mine.length;
        return { name, east: mean(0), north: mean(1) };
      });
      terrain = { size: GRID, values: terrain.values, plates: view.plateCells.map((n) => n !== null && n !== first), names };
    }
    // Direction arrows, only where two plates share the block.
    let arrows = null;
    if (terrain && terrain.names.length > 1) {
      const share = (name) => view.plateCells.filter((n) => n === name).length;
      const two = [...terrain.names].sort((a, b) => share(b.name) - share(a.name)).slice(0, 2);
      const code = (name) => data.plates.find((f) => f.properties.PlateName === name)?.properties.Code;
      const motion = plateMotion(portion.center, two.map((p) => code(p.name)), data.motion);
      if (motion) {
        arrows = { speed: motion.speed, list: two.map((p) => ({ plate: p.name, east: p.east, north: p.north, azimuth: motion.heading[code(p.name)] })) };
      }
    }
    return {
      arrows, heading, name: feature.properties.name || 'Unnamed fault', half: box, depth, exaggeration: Number(exaggeration.value),
      showSurface: simple() || surfaceToggle.checked, terrain, plane, simple: simple(), unit: unit(),
      others: view.blockFaults.filter((fault) => !isHidden(fault.feature))
        .map((fault) => ({ ...neighbour(fault, depth), focus: simple() && fault.feature === focused })),
      showFault: !isHidden(feature), selectedTrace: stretchPoints.map(local), quakes: quakesIn,
    };
  }

  /** Where the two plates part, as [distance from fault, depth] points. null depth means the sky. */
  function plateModel() {
    const { split, shape, lean } = view;
    if (!split.boundary) return { only: split.only };
    const { x, left, right } = split.boundary;
    const followsFault = Math.abs(x) <= PLATE_SNAP_KM;
    let path;
    if (!followsFault) path = [[x, null], [x, 0], [x, DEEP_KM]];
    else if (!lean) path = [[0, null], [0, 0], [0, DEEP_KM]];
    else {
      const bottom = shape.lowerBest ?? DEEP_KM;
      const edge = lean.side * offsetAtDepth(bottom, shape.dipBest);
      // Below the fault's recorded bottom, the boundary is carried on at the same angle.
      path = [[0, null], [0, 0], [edge, bottom], [lean.side * offsetAtDepth(DEEP_KM, shape.dipBest), DEEP_KM]];
    }
    return { left, right, path, offset: x, followsFault };
  }

  function update({ fresh = false } = {}) {
    if (!view) return;
    if (mode === '3d') return block.render(blockModel(), { fresh });
    const { portion, shape, heading, frame, feature } = view;
    const near = nearbyQuakes();
    if (fresh) {
      // Home framing: the fault and the quakes close by.
      const homeHalf = autoHalfWidth(shape);
      const deepest = Math.max(shape.lowerBest ?? 0, ...near.filter((q) => Math.abs(q.x) <= homeHalf).map((q) => q.quake.depth));
      view.home = { x0: -homeHalf, x1: homeHalf, depth: Math.min(DEEP_KM, Math.max(15, Math.ceil((deepest * 1.2) / 5) * 5)) };
    }
    canvas.render({
      home: view.home, name: feature.properties.name || 'Unnamed fault', fault: feature.properties, shape,
      strike: frame.strike, heading, length: portion.total, quakes: near,
      others: view.others.filter((hit) => !isHidden(hit.feature)).map((hit) => ({ ...hit, focus: simple() && hit.feature === focused })), showFault: !isHidden(feature), simple: simple(), unit: unit(),
      ends: [compassName(heading + 180), compassName(heading)],
      elevation: ground?.grid ? undefined : ground, plates: plateModel(), trueScale: !simple() && trueScale.checked,
    }, { fresh });
  }

  /** The text above the picture, which follows what is in view. */
  function describe() {
    const { portion, shape, feature } = view;
    title.textContent = `${feature.properties.name || 'Unnamed fault'} · ${+portion.length.toFixed(1)} of ${+portion.total.toFixed(1)} km mapped`;
    const block3d = mode === '3d';
    const plates = block3d ? null : plateModel();
    if (simple()) {
      title.textContent = feature.properties.name || 'Unnamed fault';
      note.textContent = summaryText(seen.shown, shape.drawable ? seen.onPlane : null);
      note.title = note.textContent;
      return;
    }
    note.textContent = [
      `${seen.shown} earthquake${seen.shown === 1 ? '' : 's'} in ${block3d ? 'the block' : 'view'}`,
      shape.drawable && seen.shown ? `${seen.onPlane} within ${NEAR_KM} km of the modeled fault plane` : null,
      block3d
        ? `${view.box * 2} km square, ${Math.round(seen.depth)} km deep`
        : `${Math.round(Math.max(-seen.x0, seen.x1))} km out, ${Math.round(seen.depth)} km deep`,
      plates?.path && !plates.followsFault ? `plate boundary ${Math.abs(Math.round(plates.offset))} km from this fault` : null,
    ].filter(Boolean).join(' · ');
    note.title = note.textContent;
  }

  // Longitudes are kept continuous so shapes crossing the date line draw in one piece.
  const latLng = (p, reference) => [p.lat, reference + (((p.lon - reference + 540) % 360) - 180)];

  /** The selected stretch on the map: a glowing line, a name tag and, in 2D, the cut. */
  function drawShapes(live = null) {
    shapes.clearLayers();
    // Other faults step back while one is being looked at.
    map.dimFaults(Boolean(view && visible));
    if (!view || !visible) return;
    const portion = live ?? view.portion;
    if (portion.length <= 0) return;
    const reference = portion.center.lon;
    const place = (p) => latLng(p, reference);
    // Kept beneath the earthquake dots.
    const style = { pane: 'selection', renderer: selectionRenderer, interactive: false, lineCap: 'round', lineJoin: 'round' };

    if (mode === 'across') {
      const frame = live ? faultFrame(portion) : view.frame;
      const heading = live ? frame.heading(view.shape.direction) : view.heading;
      const reach = Math.min(view.half, seen ? Math.max(-seen.x0, seen.x1) : view.home?.x1 ?? view.half);
      const ends = crossLine(portion.center, heading, reach);
      L.polyline(ends.map(place), { ...style, color: cssVar('--ink'), weight: 1.5, opacity: 0.45 }).addTo(shapes);
      ends.forEach((p, i) => {
        L.marker(place(p), {
          icon: L.divIcon({ className: 'cut-end', html: compassName(heading + (i ? 0 : 180)), iconSize: [34, 18] }), interactive: false,
        }).addTo(shapes);
      });
    }
    const line = portion.points.map(place);
    L.polyline(line, { ...style, color: cssVar('--fault'), weight: 18, opacity: 0.22 }).addTo(shapes);
    L.polyline(line, { ...style, color: cssVar('--fault'), weight: 6, opacity: 1 }).addTo(shapes);

    // The tag sits above the northern end, clear of the cut line through the middle.
    const [first, last] = [portion.points[0], portion.points.at(-1)];
    L.tooltip({ permanent: true, direction: 'top', offset: [0, -10], className: 'fault-label' })
      .setLatLng(place(first.lat > last.lat ? first : last))
      .setContent(el('span', null, shortFaultName(selected.feature.properties.name)))
      .addTo(shapes);
    // Read by the automated check.
    leaflet.getContainer().dataset.stretchMiddle = JSON.stringify(place(portion.center));
  }

  let endHandles = []; // the two dots at the ends of the stretch
  let slid = false; // a slide just ended, so the click that follows is not a new pick

  const moveHandles = (portion) =>
    endHandles.forEach((marker, i) => marker.setLatLng(latLng(portion.points.at(i ? -1 : 0), portion.center.lon)));

  /** Applies a new stretch, in km along the trace, and rebuilds the picture. */
  function commit([start, end]) {
    const moved = faultStretch(selected.feature, start, end);
    [selected.start, selected.end] = [moved.start, moved.end];
    refresh();
  }

  /** A dot at each end of the stretch, dragged to resize it. */
  function placeHandles() {
    handles.clearLayers();
    endHandles = [];
    if (!view || !visible) return;
    const { portion } = view;
    endHandles = ['start', 'end'].map((role, index) => {
      const marker = L.marker(latLng(portion.points.at(index ? -1 : 0), portion.center.lon), {
        draggable: true,
        title: 'Drag to resize',
        zIndexOffset: 1000,
        icon: L.divIcon({ className: `handle ${role}`, iconSize: [14, 14] }),
      }).addTo(handles);
      let next = null;
      marker.on('drag', () => {
        const { lat, lng } = marker.getLatLng();
        const hit = nearestFault({ lat, lon: wrap(lng) }, [selected.feature], 5000);
        if (!hit) return;
        const u = distanceAlong(hit);
        next = role === 'start'
          ? [Math.min(u, selected.end - MIN_STRETCH_KM), selected.end]
          : [selected.start, Math.max(u, selected.start + MIN_STRETCH_KM)];
        const moved = faultStretch(selected.feature, ...next);
        // Keep the handle on the trace.
        marker.setLatLng(latLng(moved.points.at(index ? -1 : 0), moved.center.lon));
        drawShapes(moved);
      });
      // Dragging ends with a click event, which must not pick another fault.
      marker.on('dragend', () => next && setTimeout(() => commit(next)));
      return marker;
    });
  }

  /** Where a map position falls on the selected stretch, in km along the trace, or null. */
  function onStretch(latlng) {
    if (!view || !visible) return null;
    const hit = faultUnder(latlng, [selected.feature]);
    if (!hit) return null;
    const u = distanceAlong(hit);
    return u >= selected.start && u <= selected.end ? u : null;
  }

  // Dragging the highlighted line, by mouse or finger, slides the stretch along the fault.
  leaflet.getContainer().addEventListener('pointerdown', (event) => {
    // The end dots sit on the line but resize it, so presses on them are theirs.
    if (event.button !== 0 || !event.isPrimary || picking || event.target.closest?.('.leaflet-marker-icon, .leaflet-control')) return;
    const from = onStretch(leaflet.mouseEventToLatLng(event));
    if (from === null) return;
    leaflet.dragging.disable();
    const { start, end } = selected;
    const length = end - start;
    const total = view.portion.total;
    const origin = leaflet.mouseEventToContainerPoint(event);
    let next = null;
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return;
      if (!next && leaflet.mouseEventToContainerPoint(e).distanceTo(origin) < 3) return;
      const at = leaflet.mouseEventToLatLng(e);
      const hit = nearestFault({ lat: at.lat, lon: wrap(at.lng) }, [selected.feature], 5000);
      if (!hit) return;
      const shifted = Math.max(0, Math.min(start + distanceAlong(hit) - from, total - length));
      next = [shifted, shifted + length];
      const moved = faultStretch(selected.feature, ...next);
      drawShapes(moved);
      moveHandles(moved);
      leaflet.getContainer().classList.add('sliding');
    };
    const up = (e) => {
      if (e.pointerId !== event.pointerId) return;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      leaflet.dragging.enable();
      leaflet.getContainer().classList.remove('sliding');
      if (!next) return;
      slid = true;
      setTimeout(() => {
        slid = false;
        commit(next);
      }, 50);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  }, true);

  function viewChanged(next) {
    if (!view) return;
    if (mode === '3d') {
      const first = !seen;
      seen = next;
      describe();
      if (first) drawShapes();
      return;
    }
    const moved = !seen || ['x0', 'x1', 'depth'].some((key) => Math.abs(seen[key] - next[key]) > 1e-6);
    seen = next;
    describe();
    if (!moved) return;
    // Load more ground once the view reaches past what is there.
    const needed = Math.max(-next.x0, next.x1);
    clearTimeout(widen);
    const wanted = Math.min(MAX_HALF_KM, Math.max(autoHalfWidth(view.shape) * 2, Math.ceil((needed * 1.4) / 10) * 10));
    const tooNarrow = needed > selected.half + 0.5 && selected.half < MAX_HALF_KM;
    // Far more ground than is in view means coarse terrain.
    if (tooNarrow || selected.half > wanted * 1.8) {
      widen = setTimeout(() => {
        selected.half = wanted;
        refresh();
      }, 350);
    }
    drawShapes();
  }

  /** A checkbox that shows or hides faults in the picture. */
  function visibilityBox(features, label) {
    const input = el('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', label);
    input.title = label;
    const sync = () => {
      const off = features.filter((f) => hidden.has(f)).length;
      input.checked = off < features.length;
      input.indeterminate = off > 0 && off < features.length;
    };
    input.addEventListener('change', () => {
      for (const f of features) {
        if (input.checked) hidden.delete(f);
        else hidden.add(f);
      }
      for (const box of cards.querySelectorAll('input[type="checkbox"]')) box.sync();
      update();
    });
    input.sync = sync;
    sync();
    return input;
  }

  /** The other faults in the picture with how far away each is, nearest first. */
  function neighbours() {
    const found = new Map();
    if (mode === '3d') {
      for (const { feature } of view.blockFaults) {
        found.set(feature, Math.round(nearestFault(view.portion.center, [feature], 5000)?.distance ?? 0));
      }
    } else {
      // One entry per fault, even when its trace crosses the cut more than once.
      for (const hit of view.others) {
        const away = Math.abs(Math.round(hit.x));
        found.set(hit.feature, Math.min(away, found.get(hit.feature) ?? away));
      }
    }
    return new Map([...found].sort((a, b) => a[1] - b[1]));
  }

  /** The side panel of the simple view: each fault with a box to show it and its own facts. */
  function aboutFaults() {
    const others = neighbours();
    if (!others.has(focused)) focused = null;
    let unnamed = 0;
    const entry = (feature, away) => {
      const p = feature.properties;
      const chosen = away === null;
      const name = p.name || (chosen ? 'Unnamed fault' : `Unnamed fault ${++unnamed}`);
      const rate = parseTriple(p.net_slip_rate);
      const split = view.split.boundary;
      const facts = faultFacts({
        meanings: movementMeanings(p.slip_type).map((m) => m.long),
        length: faultStretch(feature, 0, Infinity).total,
        speed: rate ? (rate.best ?? rate.min ?? rate.max) : null,
        bottom: faultShape(p).lowerBest,
        plates: chosen && split && Math.abs(split.x) <= PLATE_SNAP_KM ? [split.left, split.right] : null,
      }, unit());
      const box = el('details', 'fault-card');
      box.open = chosen ? focused === null : focused === feature;
      const summary = el('summary');
      const where = chosen ? 'The fault you chose' : `${distanceText(away, unit())} away`;
      summary.append(el('span', 'fault-name', name), el('span', 'fault-where', [where, plainMovement(p.slip_type)].filter(Boolean).join(' · ')));
      box.append(summary, ...facts.map((fact) => el('p', 'fact', fact)));
      // Opening a fault closes the rest and points it out in the picture.
      summary.addEventListener('click', () => {
        if (box.open) {
          if (focused === feature) focused = null;
        } else {
          focused = chosen ? null : feature;
          for (const other of cards.querySelectorAll('details')) if (other !== box) other.open = false;
        }
        update();
        // Bring the opened facts into sight, once the list has redrawn.
        if (focused === feature || (chosen && !box.open)) {
          requestAnimationFrame(() => cards.scrollBy({ top: box.getBoundingClientRect().top - cards.getBoundingClientRect().top - 8 }));
        }
      });
      const row = el('div', 'fault-row');
      row.append(visibilityBox([feature], `Show ${name} in the picture`), box);
      return row;
    };
    const items = [el('h3', 'cards-title', 'Faults'), el('p', 'muted', 'Check a box to show a fault. Tap its name to learn about it.'), entry(view.feature, null)];
    if (others.size) {
      const all = el('label', 'switch fault-all');
      all.append(visibilityBox([...others.keys()], 'Show or hide all other faults'), `Show other faults (${others.size})`);
      items.push(all, ...[...others].map(([feature, away]) => entry(feature, away)));
    }
    items.push(el('p', 'muted', 'Tap a dot to learn about that earthquake. Fault shapes are estimates.'));
    cards.replaceChildren(...items);
    // The button that opens this list on a phone.
    phoneButton.textContent = `Faults (${others.size + 1})`;
  }

  function listFaults() {
    phoneButton.textContent = 'Details';
    if (simple()) return aboutFaults();
    const card = (feature, open, heading) => {
      const p = feature.properties;
      const shape = faultShape(p);
      const box = el('details', 'fault-card');
      box.open = open;
      box.append(el('summary', null, heading));
      for (const meaning of movementMeanings(p.slip_type)) {
        const line = el('p', 'meaning');
        line.append(el('strong', null, `${meaning.term}: `), meaning.long);
        box.append(line);
      }
      if (!shape.drawable) {
        const missing = shape.dipBest === null ? 'Dip unknown' : 'Dip direction unknown';
        box.append(el('p', 'gap', `${missing}. Surface line only.`));
      } else if (shape.lowerBest === null) {
        box.append(el('p', 'gap', 'Depth unknown (dashed).'));
      }
      const table = el('dl');
      for (const [label, value] of faultDetails(p)) {
        const term = el('dt', TERMS[label] ? 'defined' : null, label);
        if (TERMS[label]) term.title = TERMS[label];
        table.append(term, el('dd', null, value));
      }
      box.append(table);
      const row = el('div', 'fault-row');
      row.append(visibilityBox([feature], `Show ${p.name || 'unnamed fault'} in the picture`), box);
      return row;
    };
    const items = [card(view.feature, true, view.feature.properties.name || 'Unnamed fault')];
    // One entry per fault, even when its trace crosses the cut more than once.
    const neighbours = new Map();
    if (mode === '3d') {
      for (const { feature } of view.blockFaults) neighbours.set(feature, null);
    } else {
      for (const hit of view.others) {
        const away = Math.abs(Math.round(hit.x));
        neighbours.set(hit.feature, Math.min(away, neighbours.get(hit.feature) ?? away));
      }
    }
    if (neighbours.size) {
      const heading = el('label', 'switch fault-all');
      heading.append(visibilityBox([...neighbours.keys()], 'Show or hide all other faults'), `Other faults (${neighbours.size}, thin lines)`);
      items.push(heading);
      for (const [feature, away] of neighbours) {
        const name = feature.properties.name || 'Unnamed fault';
        items.push(card(feature, false, away === null ? name : `${name} · ${away} km away`));
      }
    }
    const glossary = el('details', 'fault-card');
    glossary.append(el('summary', null, 'What do these terms mean?'));
    const entries = el('dl', 'glossary');
    for (const [name, meaning] of [...Object.entries(MOVEMENTS).map(([n, m]) => [n.replaceAll('_', ' '), m.long]), ...Object.entries(TERMS)]) {
      entries.append(el('dt', null, name), el('dd', null, meaning));
    }
    glossary.append(entries);
    items.push(glossary);
    items.push(el('p', 'muted', mode === '3d'
      ? 'Drag to rotate, right-drag to move, scroll to zoom. Double-click to centre on a point. Fault shapes are estimates.'
      : 'Drag to pan, scroll to zoom. Fault and plate shapes are estimates. Blue marks land below sea level.'));
    cards.replaceChildren(el('h3', 'cards-title', 'Faults'), el('p', 'muted', 'Check a box to show that fault in the picture.'), ...items);
  }

  /** Zooms the map so the selected stretch fills it from edge to edge. */
  function frameStretch(portion) {
    const bounds = L.latLngBounds(portion.points.map((p) => latLng(p, portion.center.lon)));
    // Allow in-between zoom levels, or the fit would round down and leave it small.
    const snap = leaflet.options.zoomSnap;
    leaflet.options.zoomSnap = 0;
    // Just enough margin for the name tag above, and the map credit line below.
    leaflet.fitBounds(bounds, { paddingTopLeft: [16, 36], paddingBottomRight: [16, 28], maxZoom: 15, animate: false });
    leaflet.options.zoomSnap = snap;
  }

  /** Rebuilds the view after a pick, a handle drag, or a need for more ground. */
  async function refresh({ fresh = false, fit = false } = {}) {
    if (!selected) return;
    pin();
    clearTimeout(widen);
    request?.abort();
    const controller = (request = new AbortController());
    const previous = view;
    view = buildView();
    view.home = previous?.home;
    const key = JSON.stringify([mode, view.samples[0], view.samples.at(-1), view.samples.length, view.half, view.portion.center]);
    const known = elevations.get(key);
    // Until new terrain arrives, keep showing the old, if it is for the same line.
    if (known) ground = known;
    else if (fresh || !previous || JSON.stringify(previous.portion.center) !== JSON.stringify(view.portion.center)) ground = undefined;
    if (fresh) seen = null;
    panel.hidden = !visible;
    map.resize();
    update({ fresh });
    drawShapes();
    placeHandles();
    if (fit) frameStretch(view.portion);
    listFaults();
    if (known) return;
    const current = view;
    const [from, to] = [-current.half, current.half];
    const grid = mode === '3d';
    try {
      const values = await fetchElevation(current.samples, anySignal(controller.signal, 45e3));
      const loaded = { from, to, values, grid };
      elevations.set(key, loaded);
      if (current !== view) return;
      ground = loaded;
    } catch {
      if (current !== view) return;
      ground ??= null;
    }
    update();
  }

  /** Starts over on the selected stretch, framed at home. */
  function open({ fit = false } = {}) {
    const shape = faultShape(selected.feature.properties);
    selected.half = Math.min(MAX_HALF_KM, autoHalfWidth(shape) * 2);
    view = null;
    ground = undefined;
    flatHost.hidden = mode === '3d';
    blockHost.hidden = mode !== '3d';
    for (const control of panel.querySelectorAll('[data-for]')) control.hidden = (control.dataset.for === '3d') !== (mode === '3d');
    return refresh({ fresh: true, fit });
  }

  /** The fault under a map position, if one is close enough to click. */
  function faultUnder(latlng, features) {
    const at = { lat: latlng.lat, lon: wrap(latlng.lng) };
    // Reach of the pointer, converted from screen pixels at this zoom and latitude.
    const km = (PICK_PIXELS * 40075 * Math.cos((at.lat * Math.PI) / 180)) / (256 * 2 ** leaflet.getZoom());
    return nearestFault(at, features, km);
  }

  // A pointer cursor over a fault shows that it can be clicked.
  let hovering = null; // the latest pointer position waiting to be checked
  const showClickable = (on, grab = false) => {
    leaflet.getContainer().classList.toggle('over-fault', on && !grab);
    leaflet.getContainer().classList.toggle('over-stretch', grab);
  };
  leaflet.on('mousemove', (event) => {
    const waiting = hovering !== null;
    hovering = event.latlng;
    if (waiting) return;
    // At most one lookup per frame.
    requestAnimationFrame(async () => {
      try {
        const features = map.faultsVisible() ? (await map.faultData()).features : null;
        const grab = Boolean(hovering) && !picking && onStretch(hovering) !== null;
        showClickable(grab || Boolean(hovering && features && faultUnder(hovering, features)), grab);
      } catch {
        showClickable(false);
      }
      hovering = null;
    });
  });
  leaflet.on('mouseout movestart', () => {
    hovering &&= null;
    showClickable(false);
  });
  faultsToggle.addEventListener('change', () => faultsToggle.checked || showClickable(false));

  leaflet.on('click', async (event) => {
    // A click on the stretch already shown keeps it as it is.
    if (!map.faultsVisible() || slid || (!picking && onStretch(event.latlng) !== null)) return;
    try {
      const [faults, plates, motion] = await Promise.all([map.faultData(), map.plateData(), map.motionData()]);
      data = { features: faults.features, plates: plates.features, motion };
    } catch (err) {
      return setStatus(err.message, true);
    }
    const hit = faultUnder(event.latlng, data.features);
    if (!hit) return;
    const portion = faultPortion(hit, FIRST_STRETCH_KM);
    selected = { feature: hit.feature, start: portion.start, end: portion.end };
    focused = null;
    // A newly picked fault is always shown.
    hidden.delete(hit.feature);
    setPicking(false);
    open({ fit: true });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && picking) setPicking(false);
  });
  pickButton.addEventListener('click', () => {
    // While the view is open or waiting for a pick, the button turns it off.
    if (picking || selected) return close();
    // Picking needs the faults on screen.
    if (!faultsToggle.checked) faultsToggle.click();
    setPicking(true);
  });
  // Without fault lines there is nothing to pick, so dots become clickable again.
  faultsToggle.addEventListener('change', () => !faultsToggle.checked && picking && setPicking(false));
  /** Closes the view and stops waiting for a pick, which would leave quake dots unclickable. */
  function close() {
    request?.abort();
    clearTimeout(widen);
    pin();
    selected = view = null;
    setPicking(false);
    shapes.clearLayers();
    handles.clearLayers();
    endHandles = [];
    map.dimFaults(false);
    panel.hidden = true;
    map.resize();
  }
  closeButton.addEventListener('click', close);
  views.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    mode = button.dataset.viewFault;
    for (const other of views.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
    if (selected) open();
  });
  trueScale.addEventListener('change', () => update({ fresh: true }));
  exaggeration.addEventListener('change', () => update());
  surfaceToggle.addEventListener('change', () => update());
  onThemeChange(() => drawShapes());
  /** Redraws the words and the picture after the unit or the level of detail changes. */
  function refreshWording() {
    panel.classList.toggle('simple', simple());
    pin();
    if (!view) return;
    update();
    if (seen) describe();
    listFaults();
  }
  detailsToggle.addEventListener('change', () => {
    try {
      localStorage.setItem('quakeDeck.details', String(detailsToggle.checked));
    } catch {
      // The choice then lasts only until the app closes.
    }
    refreshWording();
  });

  return {
    close,
    refreshWording,
    setQuakes(next) {
      pin();
      quakes = next;
      update();
    },
    setReplay(frame) {
      canvas.setReplay(frame);
      block.setReplay(frame);
    },
    /** The Underground view belongs to the map tab. */
    setVisible(on) {
      visible = on;
      if (!on) setPicking(false);
      panel.hidden = !on || !view;
      drawShapes();
      placeHandles();
    },
  };
}
