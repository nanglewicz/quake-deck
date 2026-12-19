// The depth panel: pick a stretch of fault on the map and explore the ground beneath it.
/* global L */
import {
  makeSection, faultPortion, faultStretch, distanceAlong, faultFrame, relativeToFault, crossLine, autoHalfWidth,
  planeDistance, pointsAlong, plateSplit, plateAt, faultCrossings, nearestFault, faultShape, faultDetails,
  offsetAtDepth, sectionDip, compassName, azimuthOf, angleBetween, plateMotion, shortFaultName,
  parseTriple,
} from './section-core.mjs';
import { distanceText } from './plain.mjs';
import { faultFacts, summaryText, speedText } from './simple.mjs';
import { createSectionCanvas, NEAR_KM } from './section-draw.mjs';
import { createBlockCanvas } from './section-3d.mjs';
import { movementMeanings, plainMovement, MOVEMENTS, TERMS } from './terms.mjs';
import { el, cssVar, anySignal } from './format.mjs';
import { loadImagery, loadElevations } from './imagery.mjs';
import { onThemeChange } from './theme.mjs';
import { loadSlabs, slabsIfLoaded, loadRecentFaults, loadCrust, crustIfLoaded } from './extra-data.mjs';
import { slabDepthAt, fillGaps, plateShape, sinkingPlate } from './slab.mjs';
import { fillSlabGrid, slabSolid } from './slab-body.mjs';
import { crustDepthAt } from './crust.mjs';
import {
  arrowSets, lateralUnknown, rockBoundaryKm, majorPlates, slipSenses, faultParts, faultRake, slipVector, pushArrows, signedDistance, isOnFault, faultSurface, surfaceDistance, distanceToFault, faultPlane,
} from './quake-motion.mjs';
import { rankFaults, senseOfRake } from './attribution.mjs';
import { fetchDetail } from './detail.mjs';
import { faultsNear, recentFacts, lastMoved } from './recent-faults.mjs';

const ELEVATION_URL = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/getSamples';
const SAMPLES = 480;
/** Terrain points along each side of the 3D block. */
const GRID = 31;
// Fingers need a wider target than a mouse pointer.
const PICK_PIXELS = window.matchMedia('(pointer: coarse)').matches ? 18 : 8;
const FIRST_STRETCH_KM = 50;
const FOCUS_REACH_KM = 100; // an earthquake farther than this from every mapped fault is not tied to one
const MIN_STRETCH_KM = 2;
/** How far to each side of the fault ground can be loaded. */
const MAX_HALF_KM = 600;
const DEEP_KM = 800;
/** The deepest plate contour the 3D block will grow to show. */
const SLAB_SHOWN_KM = 250;
/** Where a plate sinks beneath a fault, the picture is this many km wide on each side, so the whole plate is in view. */
const PLATE_REACH_KM = 500;
/** In 3D, a block this wide on each side shows a sinking plate in proportion to the fault. */
const PLATE_BLOCK_HALF_KM = 200;
/** The sizes the Zoom out button steps through after the block that fits the fault. */
const BLOCK_STEPS = [50, 150, PLATE_BLOCK_HALF_KM];
const STEP_NAMES = ['Fault', 'Neighborhood', 'Region', 'Plate'];
/** In the plate view, only faults moving at least this fast (mm a year) make up the zone of slices. */
const ZONE_MIN_RATE = 0.5;
const RAD = Math.PI / 180;
/** A plate must cover at least this share of the block to be named, shaded or given arrows. */
const MIN_PLATE_SHARE = 0.1;
const BOUNDARY_COLOR = '#be123c';
/** A fault whose bottom is not recorded is drawn this deep, fading out, instead of running off the picture. */
/** The plate outlines are coarse; a boundary this close to the fault is drawn along it. */
const PLATE_SNAP_KM = 30;
const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

let noaaDownUntil = 0; // when NOAA's service fails, other sources are used for a few minutes

/** Heights for these points: from NOAA, or from terrain tiles when NOAA cannot be reached. */
async function fetchElevation(wanted, signal) {
  if (Date.now() >= noaaDownUntil) {
    try {
      // A short wait: when NOAA is slow, the terrain tiles are quicker than waiting it out.
      return await fetchNoaa(wanted, anySignal(signal, 6e3));
    } catch (err) {
      if (signal.aborted) throw err;
      noaaDownUntil = Date.now() + 5 * 60e3;
    }
  }
  return loadElevations(wanted, signal);
}

async function fetchNoaa(wanted, signal) {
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

export function createSection({ map, elements, setStatus, unit, card, selectedQuake = () => null }) {
  const { panel, plot, cards, title, note, pickButton, faultsToggle, hint, views, trueScale, closeButton, exaggeration, surfaceToggle, satelliteToggle, satelliteOpacity, slabToggle, slabLabel, detailsToggle } = elements;
  const leaflet = map.leaflet;
  const flatHost = el('div', 'stack');
  const blockHost = el('div', 'stack');
  blockHost.hidden = true;
  plot.append(flatHost, blockHost);
  const canvas = createSectionCanvas(flatHost, { onView: viewChanged, onPick: pin });
  const block = createBlockCanvas(blockHost, {
    onView: viewChanged, onPick: pin, nearKm: NEAR_KM,
    // Clicking the dashed box of the step before zooms back in to it.
    onStep: (step) => zoomBlock(step),
    // Clicking a faint fault line in the block switches that fault on.
    onFault(feature) {
      setFault(feature, true);
      update();
      listFaults();
    },
  });
  let pinned = null; // the open earthquake card

  /** Opens the card for a tapped earthquake beside it, or closes it when called with nothing. */
  function pin(quake, x, y) {
    pinned?.remove();
    pinned = null;
    pinnedQuake = null;
    if (!quake) return;
    pinnedQuake = quake;
    wantDetail(quake);
    pinned = el('div', 'pinned-card');
    pinnedNote = el('div', 'attribution');
    const close = el('button', 'close-card', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => pin());
    pinned.append(card(quake), pinnedNote, close);
    fillNote();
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
  const pictures = new Map();
  const details = new Map(); // USGS records by quake id: focal mechanism and location errors, or null when there are none
  const asked = new Set();
  const attributions = new Map(); // which fault each quake in the block most likely belongs to, by quake id
  let pendingDetails = 0;
  let pinnedQuake = null;
  let pinnedNote = null;
  const hidden = new Set(); // faults switched off in the Underground view

  let quakes = [];
  let mode = '3d';
  let data = null; // { features, plates }
  let selected = null; // the fault and the stretch of it, in km along the trace
  let view = null; // geometry for what is loaded
  let seen = null; // what the picture currently shows
  let ground = null; // the last terrain loaded: { from, to, values }
  let picking = false;
  let blockLevel = 0; // how far the 3D block has been zoomed out
  const forced = { on: new Set(), off: new Set() }; // faults the person switched on or off in the 3D block
  const boundaryLayer = L.layerGroup().addTo(leaflet);
  let boundaryFeatures = null;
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
  // On a wide screen the fault list can be folded away to give the picture the room.
  const cardsToggle = panel.querySelector('#cards-toggle');
  /** The heading of the fault list, with a button that folds the list away. */
  const cardsTitle = () => {
    const hide = el('button', 'cards-hide', 'Hide ›');
    hide.type = 'button';
    hide.title = 'Hide the list of faults to give the picture the room';
    hide.addEventListener('click', () => cardsToggle.click());
    const head = el('div', 'cards-head');
    head.append(el('h3', 'cards-title', 'Faults'), hide);
    return head;
  };
  const cardsTab = panel.querySelector('#cards-tab');
  cardsTab.addEventListener('click', () => cardsToggle.click());
  const foldCards = (folded) => {
    cardsTab.hidden = !folded;
    panel.classList.toggle('cards-collapsed', folded);
    cardsToggle.textContent = folded ? 'Show faults' : 'Hide faults';
    cardsToggle.title = folded ? 'Show the list of faults' : 'Hide the list of faults to give the picture the room';
    cardsToggle.setAttribute('aria-expanded', String(!folded));
    window.dispatchEvent(new Event('resize'));
  };
  try {
    foldCards(localStorage.getItem('quakeDeck.cardsFolded') === 'true');
  } catch {
    foldCards(false);
  }
  cardsToggle.addEventListener('click', () => {
    const folded = !panel.classList.contains('cards-collapsed');
    foldCards(folded);
    try {
      localStorage.setItem('quakeDeck.cardsFolded', String(folded));
    } catch {
      // The choice then lasts only until the app closes.
    }
  });
  panel.classList.toggle('simple', simple());
  const isHidden = (feature) => hidden.has(feature);
  /** In 3D only the nearest faults are drawn to begin with; the rest wait to be asked for. */
  const faultOn = (feature) => {
    if (mode !== '3d' || !view || feature === selected?.feature) return !hidden.has(feature);
    return forced.on.has(feature) || (!forced.off.has(feature) && view.auto.has(feature));
  };
  function setFault(feature, on) {
    if (mode !== '3d' || !view || feature === selected?.feature) {
      if (on) hidden.delete(feature);
      else hidden.add(feature);
      return;
    }
    forced.on.delete(feature);
    forced.off.delete(feature);
    (on ? forced.on : forced.off).add(feature);
  }
  let focused = null; // another fault being read about in the simple view, highlighted in the picture

  const syncButton = () => pickButton.setAttribute('aria-pressed', String(picking || Boolean(selected)));

  function setPicking(on) {
    picking = on;
    leaflet.getContainer().classList.toggle('picking', on);
    syncButton();
    hint.hidden = !on;
    hint.textContent = 'Click the part of a fault you want to look beneath, or a red dashed plate boundary';
    if (on) leaflet.closePopup();
    syncBoundaries();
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

  /** An outline of a fault's trace, thinned so long runs stay light. */
  function faintTrace({ feature, points }) {
    const step = Math.max(1, Math.ceil((points.length - 1) / 12));
    const trace = points.filter((_, i) => i % step === 0 || i === points.length - 1);
    return { name: feature.properties.name || 'Unnamed fault', movement: feature.properties.slip_type, trace, plane: null };
  }

  /** A neighbouring fault for the 3D block: its trace and, when recorded, how it slopes. */
  function neighbour(fault, depth) {
    const { feature } = fault;
    const shape = faultShape(feature.properties);
    const out = faintTrace(fault);
    const { trace } = out;
    const parts = faultParts(shape.upper, shape.lowerBest, Math.min(depth, view.crustBase));
    const strike = azimuthOf(trace.at(-1)[0] - trace[0][0], trace.at(-1)[1] - trace[0][1]);
    const lean = sectionDip(shape, strike, shape.direction ?? 90);
    if (!lean) {
      // No recorded angle: a vertical curtain, as deep as such faults usually are.
      const flat = (down) => trace.map(([e, n]) => [e, n, -down]);
      out.plane = { top: flat(parts.lockedFrom), bottom: flat(Math.min(depth, parts.lockedTo)), deep: flat(Math.min(depth, parts.slidingTo)), surface: flat(0), known: false, parts };
      return out;
    }
    // The plane slopes at right angles to the trace, on the side the dataset names.
    const toward = [strike + 90, strike - 90].sort(
      (a, b) => angleBetween(a, shape.direction ?? a) - angleBetween(b, shape.direction ?? b),
    )[0] * (Math.PI / 180);
    const top = parts.lockedFrom;
    const known = shape.lowerBest !== null;
    const bottom = Math.min(depth, parts.lockedTo);
    const edge = (down) => {
      const reach = offsetAtDepth(down, shape.dipBest);
      return trace.map(([e, n]) => {
        // Where the plane would leave through a wall of the block, it stops at the wall, so the shape is not bent.
        const [de, dn] = [Math.sin(toward), Math.cos(toward)];
        const room = Math.min(de > 1e-9 ? (view.box - e) / de : de < -1e-9 ? (-view.box - e) / de : Infinity, dn > 1e-9 ? (view.box - n) / dn : dn < -1e-9 ? (-view.box - n) / dn : Infinity);
        const use = reach > room && reach > 0 ? (down * Math.max(0, room)) / reach : down;
        const r = reach > 0 ? (reach * use) / down : 0;
        return [e + r * de, n + r * dn, -use];
      });
    };
    out.plane = { top: edge(top), bottom: edge(bottom), deep: edge(Math.min(depth, parts.slidingTo)), surface: edge(0), known, parts };
    return out;
  }

  /**
   * The four zoom steps: Fault, Neighborhood, Region, Plate. Each is wider and deeper than the one before. The first goes
   * down to the base of the crust.
   */
  function blockSteps(autoBox, crustBase) {
    const halves = [autoBox];
    for (const nominal of BLOCK_STEPS) halves.push(Math.max(nominal, Math.ceil(halves.at(-1) * 1.6)));
    // The first step stops at the base of the crust; deeper steps show the mantle below it.
    const depths = [crustBase];
    for (const nominal of [60, 150, SLAB_SHOWN_KM]) depths.push(Math.min(DEEP_KM, Math.max(nominal, Math.ceil((depths.at(-1) * 1.4) / 5) * 5)));
    return halves.map((half, i) => ({ name: STEP_NAMES[i], half, depth: depths[i] }));
  }

  let crustAsked = false;
  const loggedRake = new WeakSet();

  /** Everything that follows from the selected stretch and how much ground is loaded. */
  function buildView() {
    const { feature, half } = selected;
    const shape = faultShape(feature.properties);
    const portion = stretch();
    // The block is centred on the earthquake when the view was opened on one, otherwise on the middle of the stretch.
    const centre = selected.focus ?? portion.center;
    const gap = selected.focus ? makeSection(centre, portion.center).length : 0;
    const frame = faultFrame(portion);
    const heading = frame.heading(shape.direction);
    const autoBox = Math.ceil(Math.max(portion.length / 2 + gap, autoHalfWidth(shape)) * 1.2);
    // The base of the crust here, from CRUST1.0; 30 km until it arrives or if it is missing.
    const crustData = crustIfLoaded();
    if (!crustData && !crustAsked) {
      crustAsked = true;
      loadCrust().then(() => mode === '3d' && selected && refresh({})).catch(() => {});
    }
    const crustBase = crustDepthAt(crustData, centre.lat, centre.lon);
    const steps = mode === '3d' ? blockSteps(autoBox, crustBase) : [{ name: STEP_NAMES[0], half: autoBox, depth: crustBase }];
    const level = Math.min(blockLevel, steps.length - 1);
    const box = steps[level].half;
    const origin = makeSection(centre, { lat: centre.lat, lon: centre.lon + 1 });
    const cut = crossLine(portion.center, heading, half);
    const section = makeSection(...cut);
    const others = faultCrossings(section, data.features)
      .filter((hit) => hit.feature !== feature)
      .map((hit) => ({ ...hit, x: hit.s - half, shape: faultShape(hit.feature.properties) }));
    const blockFaults = mode === '3d' ? faultsInBlock(feature, origin, box) : [];
    // How far each fault in the block is from the chosen one. The two nearest are shown to begin with.
    const away = new Map();
    for (const { feature: other } of blockFaults) {
      if (!away.has(other)) away.set(other, nearestFault(centre, [other], 5000)?.distance ?? Infinity);
    }
    const auto = new Set([...away].sort((a, b) => a[1] - b[1]).slice(0, 2).map(([other]) => other));
    return {
      feature, shape, portion, frame, heading, half, cut, center: centre, others, steps, level, away, auto, blockFaults, crustBase,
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

  /** Lines of the plate outlines that run through the block, as runs of [east, north]. */
  function boundaryRuns(names, local, box) {
    const runs = [];
    for (const feature of data.plates) {
      if (!names.includes(feature.properties.PlateName)) continue;
      const { type, coordinates } = feature.geometry;
      for (const [outer] of type === 'Polygon' ? [coordinates] : coordinates) {
        let run = [];
        const finish = () => {
          if (run.length > 1) runs.push(run);
          run = [];
        };
        for (const [lon, lat] of outer) {
          const p = local({ lat, lon });
          if (Math.abs(p[0]) <= box && Math.abs(p[1]) <= box) run.push(p);
          else finish();
        }
        finish();
      }
    }
    return runs;
  }

  /**
   * The faults that make up a plate boundary zone, side by side across it, and how fast the crust between them moves
   * relative to the plate that is held still. Returns null when there is not a real zone.
   */
  function zoneModel(local, names, box) {
    const az = view.frame.strike * RAD;
    const u = [Math.sin(az), Math.cos(az)];
    const across = [Math.cos(az), -Math.sin(az)]; // to the right of the strike
    const acrossOf = ([e, n]) => e * across[0] + n * across[1];
    const byFault = new Map();
    for (const run of view.blockFaults) {
      const rate = parseTriple(run.feature.properties.net_slip_rate);
      const best = rate ? (rate.best ?? rate.min ?? rate.max) : null;
      if (best === null || best < ZONE_MIN_RATE) continue;
      const entry = byFault.get(run.feature) ?? { feature: run.feature, rate: best, runs: [] };
      entry.runs.push(run.points);
      byFault.set(run.feature, entry);
    }
    const faults = [];
    for (const entry of byFault.values()) {
      const all = entry.runs.flat();
      const longest = entry.runs.reduce((a, b) => (b.length > a.length ? b : a));
      const heading = azimuthOf(longest.at(-1)[0] - longest[0][0], longest.at(-1)[1] - longest[0][1]);
      const off = angleBetween(heading, view.frame.strike);
      // Only faults running along the boundary belong to it.
      if (off > 35 && off < 145) continue;
      const position = all.reduce((s, p) => s + acrossOf(p), 0) / all.length;
      faults.push({ ...entry, position, name: entry.feature.properties.name || 'Unnamed fault' });
    }
    faults.sort((a, b) => b.rate - a.rate);
    const major = faults.slice(0, 8).sort((a, b) => a.position - b.position);
    if (major.length < 2) return null;
    const held = names.find((p) => p.name === 'North America') ?? names[names.length - 1];
    const heldSide = Math.sign(acrossOf([held.east, held.north])) || 1;
    // Each slice moves by the total rate of the faults between it and the plate held still.
    const slices = Array.from({ length: major.length + 1 }, (_, j) => {
      const between = heldSide > 0 ? major.slice(j) : major.slice(0, j);
      return between.reduce((s, f) => s + f.rate, 0);
    });
    const dextral = major.reduce((s, f) => s + (slipSenses(f.feature.properties.slip_type).dextral ? f.rate : 0), 0);
    const sinistral = major.reduce((s, f) => s + (slipSenses(f.feature.properties.slip_type).sinistral ? f.rate : 0), 0);
    const sets = arrowSets(dextral >= sinistral ? 'Dextral' : 'Sinistral');
    const movingSide = heldSide > 0 ? 'left' : 'right';
    return {
      u, across, positions: major.map((f) => f.position), slices, heldSide, heldName: held.name,
      along: sets[movingSide][0] || 1, total: Math.max(...slices, 0.1),
      faults: major.map((f) => ({ name: f.name, rate: f.rate, runs: f.runs })),
    };
  }

  /** The other faults of the block as candidates for attribution: each trace with its dip, orientation and motion. */
  function otherCandidates(blockFaults) {
    const keys = new Map();
    return blockFaults.flatMap(({ feature, points }) => {
      if (!keys.has(feature)) keys.set(feature, `f${keys.size}`);
      const step = Math.max(1, Math.ceil((points.length - 1) / 40));
      const trace = points.filter((_, i) => i % step === 0 || i === points.length - 1);
      if (trace.length < 2) return [];
      const shape = faultShape(feature.properties);
      const strike = azimuthOf(trace.at(-1)[0] - trace[0][0], trace.at(-1)[1] - trace[0][1]);
      const lean = sectionDip(shape, strike, shape.direction ?? 90);
      const dip = lean ? shape.dipBest : 90;
      const dipAz = lean
        ? [strike + 90, strike - 90].sort((a, b) => angleBetween(a, shape.direction ?? a) - angleBetween(b, shape.direction ?? b))[0]
        : strike + 90;
      const surface = faultSurface(trace, dip, dipAz);
      if (!surface) return [];
      const { rake } = faultRake(feature.properties.average_rake, feature.properties.slip_type, feature.properties.catalog_name);
      return [{
        key: keys.get(feature), name: feature.properties.name || 'unnamed fault', surface, dipKnown: Boolean(lean),
        plane: faultPlane({ strike, dip, dipDirection: dipAz }), vector: slipVector(strike, dip, rake, dipAz),
      }];
    });
  }

  /** Asks USGS for the record of an earthquake once: its focal mechanism and how well its place is known. */
  function wantDetail(quake) {
    if (asked.has(quake.id) || quake.source === 'EMSC') return;
    asked.add(quake.id);
    pendingDetails++;
    fetchDetail(quake.id, AbortSignal.timeout(20e3)).then((found) => details.set(quake.id, found)).finally(() => {
      pendingDetails--;
      clearTimeout(detailTimer);
      // Several arrive together: redraw once.
      detailTimer = setTimeout(() => {
        if (panel.hidden || !view) return;
        if (mode === '3d') update();
        fillNote();
      }, 250);
    });
  }
  let detailTimer = 0;

  /** The larger quakes of the block, which are the ones that have a mechanism, a dozen at a time. */
  function wantDetails(inBlock) {
    const larger = inBlock.filter((q) => q.quake.mag >= 4.5 && q.attr.ranked.length && !asked.has(q.quake.id)).sort((a, b) => b.quake.mag - a.quake.mag);
    for (const q of larger) {
      if (pendingDetails >= 12) break;
      wantDetail(q.quake);
    }
  }

  /** What the open earthquake card says about the fault it belongs to. */
  function fillNote() {
    if (!pinnedNote || !pinnedQuake) return;
    const attr = attributions.get(pinnedQuake.id);
    pinnedNote.replaceChildren();
    if (!attr) return;
    const detail = details.get(pinnedQuake.id);
    const far = (km) => distanceText(km, unit());
    const [first, second] = attr.ranked;
    const lines = [];
    if (attr.label === 'likely') lines.push(`Most likely on the ${first.name}, ${far(first.distanceKm)} from it.`);
    else if (attr.label === 'possible' && second && second.share >= 0.15) lines.push(`Could be on the ${first.name} (${far(first.distanceKm)}) or the ${second.name} (${far(second.distanceKm)}). The place is too uncertain to say which.`);
    else if (attr.label === 'possible') lines.push(`Possibly on the ${first.name}, ${far(first.distanceKm)} from it, but not certain.`);
    else lines.push('Not clearly on any fault mapped here. Many quakes happen on faults that are not on the map.');
    const fit = attr.top?.fit;
    if (fit && detail?.planes) {
      const kind = detail.kind === 'moment-tensor' ? 'moment tensor' : 'focal mechanism';
      lines.push(`USGS's ${kind} shows ${senseOfRake(fit.rake)} motion, which ${fit.factor >= 0.6 ? 'agrees with' : 'differs from'} the mapped fault.`);
    } else if (asked.has(pinnedQuake.id) && !details.has(pinnedQuake.id)) {
      lines.push('Checking USGS for a focal mechanism…');
    } else if (detail === null || !detail?.planes) {
      lines.push('USGS has not published a focal mechanism for it, so any slip drawn follows the fault.');
    }
    if (attr.top?.key === 'selected') lines.push('Its slip is shown on the selected fault.');
    pinnedNote.append(el('strong', null, 'Which fault'), ...lines.map((t) => el('p', 'muted', t)));
  }

  /** Everything the 3D block draws, in km east and north of the middle of the stretch. */
  function blockModel() {
    const { portion, shape, heading, lean, box, origin, feature, level } = view;
    const plateView = level > 0;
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
      quakesIn.push({ quake, east, north, fromPlane, beyond: !at });
    }
    // Fault view goes down to the base of the crust plus a thin strip of mantle; each zoom step is deeper still.
    const depth = view.steps[level].depth;
    // Hard rock above, soft below. The change is deeper when quakes near the fault go deeper.
    const nearDepths = quakesIn.filter((q) => q.fromPlane !== null && q.fromPlane <= 20).map((q) => q.quake.depth);
    const rock = { crustBase: view.crustBase, boundary: rockBoundaryKm(nearDepths, view.crustBase), approximate: true };
    // A sinking plate only appears once the block is deep enough to reach it.
    const thick = Math.max(8, Math.min(30, depth * 0.2));
    const sheet = plateView ? slabGrid() : null;
    const key = `${depth}|${thick}`;
    if (sheet && view.solidKey !== key) {
      view.solidKey = key;
      view.solid = slabSolid(sheet.grid, box, thick, depth);
    }
    const solid = sheet && view.solid.faces.length ? view.solid : null;
    const sinking = solid ? sinkingPlate(sheet.region) : null;
    view.plate = solid ? { region: sheet.region, name: sinking.name } : null;
    slabLabel.hidden = !view.plate;
    const slabOn = solid && slabToggle.checked;
    let plane = null;
    const known = shape.lowerBest !== null;
    const parts = faultParts(shape.upper, shape.lowerBest, rock.crustBase);
    // The fault plane runs down to where quakes stop (lower_seis_depth), then a fading band to the base of the crust.
    const strikeNow = view.frame.strike;
    const dipAzimuth = lean ? (heading + (lean.side > 0 ? 0 : 180)) % 360 : null;
    const hanging = dipAzimuth !== null && angleBetween(dipAzimuth, (strikeNow + 90) % 360) < 90 ? 'right' : 'left';
    {
      const lowerDepth = Math.min(depth, parts.lockedTo);
      const deepDepth = Math.min(depth, parts.slidingTo);
      const edge = (down) => stretchPoints.map((p) => {
        const [e, n] = local(p);
        if (!lean) return [e, n, -down];
        const azimuth = (dipAzimuth * Math.PI) / 180;
        const [de, dn] = [Math.sin(azimuth), Math.cos(azimuth)];
        const reach = offsetAtDepth(down, shape.dipBest);
        // A gently dipping plane stops at the wall of the block, where it would otherwise leave it.
        const room = Math.min(de > 1e-9 ? (box - e) / de : de < -1e-9 ? (-box - e) / de : Infinity, dn > 1e-9 ? (box - n) / dn : dn < -1e-9 ? (-box - n) / dn : Infinity);
        const use = reach > room && reach > 0 ? (down * Math.max(0, room)) / reach : down;
        const r = reach > 0 ? (reach * use) / down : 0;
        return [e + r * de, n + r * dn, -use];
      });
      plane = { top: edge(lean ? parts.lockedFrom : 0), bottom: edge(lowerDepth), deep: edge(deepDepth), surface: edge(0), known: known && Boolean(lean), parts };
    }
    // The plates in the block. One that covers only a sliver of it is left out.
    let terrain = ground?.grid ? ground : ground === null ? null : undefined;
    let majors = [];
    let boundary = null;
    let arrows = null;
    let zone = null;
    if (terrain) {
      view.plateCells ??= view.samples.map((p) => plateAt(p, data.plates));
      const cells = view.plateCells;
      majors = plateView ? majorPlates(cells, MIN_PLATE_SHARE).slice(0, 3) : [];
      const names = majors.map((name) => {
        // Label each plate at the middle of its part of the block.
        const mine = cells.flatMap((n, i) => (n === name ? [local(view.samples[i])] : []));
        const mean = (k) => mine.reduce((s, p) => s + p[k], 0) / mine.length;
        return { name, east: mean(0), north: mean(1) };
      });
      terrain = {
        size: GRID, values: terrain.values, names,
        points: view.samples,
        imagery: satelliteToggle.checked ? pictures.get(terrain.key)?.imagery ?? null : null,
        plates: cells.map((n) => majors.length > 1 && majors.indexOf(n) > 0),
        cells: cells.map((n) => Math.max(0, majors.indexOf(n))),
      };
      if (majors.length > 1) boundary = boundaryRuns(majors, local, box);
      // Arrows only for the two plates that meet here, and only if the plate model has them.
      if (majors.length > 1 && level >= 2) {
        const code = (name) => data.plates.find((f) => f.properties.PlateName === name)?.properties.Code;
        const two = names.slice(0, 2);
        const motion = plateMotion(portion.center, two.map((p) => code(p.name)), data.motion);
        if (motion) {
          const list = two.map((p) => ({ plate: p.name, east: p.east, north: p.north, azimuth: motion.heading[code(p.name)] }));
          // Moving toward each other, apart, or sliding past?
          const [a, b] = list;
          const gap = [b.east - a.east, b.north - a.north];
          const closing = (Math.sin((a.azimuth * Math.PI) / 180) * gap[0] + Math.cos((a.azimuth * Math.PI) / 180) * gap[1]) / (Math.hypot(...gap) || 1);
          const kind = closing > 0.5 ? 'together' : closing < -0.5 ? 'apart' : 'past';
          arrows = { speed: motion.speed, list, kind, dives: Boolean(slabOn && kind === 'together' && sinking.pb && two.some((p) => p.name === sinking.pb)) };
        }
      }
    }
    // The plate view of a boundary such as California's: a zone of faults with slices of crust between them.
    if (level === 3 && majors.length > 1 && boundary?.length && terrain) zone = zoneModel(local, terrain.names, box);
    // The slices slide in a boundary zone; the plate arrows give way to that.
    if (zone) arrows = null;
    const slipType = feature.properties.slip_type;
    const rateTriple = parseTriple(feature.properties.net_slip_rate);
    const rate = rateTriple ? (rateTriple.best ?? rateTriple.min ?? rateTriple.max) : null;
    const motion = {
      sets: arrowSets(slipType, hanging), strike: strikeNow, hanging, slipType, vertical: Boolean(lean),
      sidewaysUnknown: lateralUnknown(slipType),
      senses: slipSenses(slipType),
      rateText: rate === null ? null : (simple() ? speedText(rate, unit()) : `about ${+rate.toFixed(2)} mm a year`),
      // Dips toward the hanging side: where the plane lies at a depth, across the fault (km, right of strike positive).
      reachPerKm: lean ? (hanging === 'right' ? 1 : -1) * offsetAtDepth(1, shape.dipBest) : 0,
      type: slipType,
    };
    // The fault as a plane through the middle of the stretch, which way each side moves, and which quakes are on it.
    // A fault with no recorded dip is drawn vertical, the right-hand side taken as the hanging side.
    const rakeInfo = faultRake(feature.properties.average_rake, slipType, feature.properties.catalog_name);
    const dipDirection = lean ? dipAzimuth : (strikeNow + 90) % 360;
    const vector = slipVector(strikeNow, lean ? shape.dipBest : 90, rakeInfo.rake, dipDirection);
    if (rakeInfo.conflict && !loggedRake.has(feature)) {
      loggedRake.add(feature);
      console.info(`Rake of ${feature.properties.name || 'unnamed fault'} contradicts its slip type (${slipType}); drawn from the slip type.`);
    }
    // The surface the block is cut along follows the drawn trace, not just its average direction.
    const dipNow = lean ? shape.dipBest : 90;
    const surface = faultSurface(stretchPoints.map(local), dipNow, dipDirection);
    const slip = {
      vector, plane: vector?.plane ?? null, surface: vector ? surface : null, rake: rakeInfo, parts, push: vector ? pushArrows(vector, rakeInfo.rake) : null,
      extent: portion.length, dipKnown: Boolean(lean),
    };
    // Each quake is weighed against every mapped fault in the block, not only the selected one. It moves the selected
    // fault only when that is the fault it most likely belongs to, and then along its own focal mechanism where known.
    const candidates = [
      ...(surface ? [{
        key: 'selected', name: feature.properties.name || 'unnamed fault', surface, dipKnown: Boolean(lean),
        plane: vector?.plane ?? faultPlane({ strike: strikeNow, dip: dipNow, dipDirection }), vector,
      }] : []),
      ...(view.otherCandidates ??= otherCandidates(view.blockFaults)),
    ];
    candidates.forEach((c, i) => Object.assign(c, { id: i, ref: c.ref ?? c }));
    view.attributed ??= new Map();
    for (const q of quakesIn) {
      const spot = [q.east, q.north, -q.quake.depth];
      q.signed = vector ? (surface ? surfaceDistance(surface, spot) : signedDistance(vector.plane, spot)) : null;
      const detail = details.get(q.quake.id) ?? null;
      let known = view.attributed.get(q.quake.id);
      if (!known || known.detail !== detail) {
        known = { detail, result: rankFaults(candidates.map((c) => ({ ...c, distanceKm: distanceToFault(c.surface, spot) })), detail) };
        view.attributed.set(q.quake.id, known);
      }
      q.attr = known.result;
      attributions.set(q.quake.id, q.attr);
      // The quake slips the fault it is matched to, along its own mechanism or else that fault's mapped motion.
      const hanging = q.attr.top ? q.attr.top.fit?.slip ?? q.attr.top.ref?.vector?.hanging ?? null : null;
      q.slipCut = hanging ? q.attr.top.ref.id : null;
      q.slipDir = hanging ? { hanging, footwall: hanging.map((v) => -v) } : null;
      q.onFault = hanging ? q.attr.top.key === 'selected' : false;
    }
    wantDetails(quakesIn);
    return {
      focusId: selected?.quake?.id ?? null,
      slip, cuts: Object.fromEntries(candidates.map((c) => [c.id, { surface: c.surface, vector: c.vector }])),
      slabSolid: slabOn ? solid : null, slabName: sinking?.name ?? null, slabTopAt: slabOn ? solid.depthAt : null,
      rock, motion, zone, boundary, arrows, level, levels: view.steps.length, stepName: view.steps[level].name,
      prev: level > 0 ? { half: view.steps[level - 1].half, depth: view.steps[level - 1].depth, name: view.steps[level - 1].name } : null,
      center: [0, 0], rotate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      heading, name: feature.properties.name || 'Unnamed fault', half: box, depth, exaggeration: Number(exaggeration.value),
      showSurface: simple() || surfaceToggle.checked, satelliteOpacity: Number(satelliteOpacity.value) / 100, terrain, plane, simple: simple(), unit: unit(),
      others: view.blockFaults.map((fault) => {
        const on = faultOn(fault.feature);
        return { ...(on ? neighbour(fault, depth) : faintTrace(fault)), feature: fault.feature, shown: on, focus: simple() && fault.feature === focused };
      }),
      // A plate boundary is drawn as the boundary line, not as a fault.
      showFault: !isHidden(feature) && !feature.properties.plateBoundary, selectedTrace: stretchPoints.map(local), quakes: quakesIn,
    };
  }

  const slabBounds = new WeakMap(); // each depth line's lon/lat extent, so far-away lines are skipped quickly
  let slabAsked = false;

  /** The depth lines whose extent comes within reachKm of a place, so far-away ones are skipped quickly. */
  function linesNear(slabs, center, reachKm) {
    const reach = reachKm / 111;
    const reachLon = reach / Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
    return slabs.lines.filter((line) => {
      let b = slabBounds.get(line);
      if (!b) {
        const flat = line[2];
        b = { lon: [Infinity, -Infinity], lat: [Infinity, -Infinity] };
        for (let i = 0; i < flat.length; i += 2) {
          b.lon = [Math.min(b.lon[0], flat[i]), Math.max(b.lon[1], flat[i])];
          b.lat = [Math.min(b.lat[0], flat[i + 1]), Math.max(b.lat[1], flat[i + 1])];
        }
        slabBounds.set(line, b);
      }
      const dLon = Math.abs(((center.lon - (b.lon[0] + b.lon[1]) / 2 + 540) % 360) - 180);
      return !(center.lat < b.lat[0] - reach || center.lat > b.lat[1] + reach || dLon > (b.lon[1] - b.lon[0]) / 2 + reachLon);
    });
  }

  /**
   * The top of a sinking plate along the 2D cut: [{ points: [[km along the cut, depth] or null], region }], or null
   * when no plate lies under it.
   */
  function slabProfile() {
    const slabs = slabsIfLoaded();
    if (!slabs) {
      if (!slabAsked) {
        slabAsked = true;
        loadSlabs().then(() => selected && refresh({ fresh: true })).catch(() => {});
      }
      return null;
    }
    const count = 120;
    const spots = pointsAlong(view.cut, count);
    const subset = { regions: slabs.regions, lines: linesNear(slabs, spots[count >> 1], view.half + 100) };
    if (!subset.lines.length) return null;
    let region = null;
    const depths = spots.map((spot) => {
      const found = slabDepthAt(subset, spot);
      if (!found || found.depth > SLAB_SHOWN_KM) return null;
      region ??= found.region;
      return found.depth;
    });
    const points = fillGaps(depths, 12).map((d, i) => (d === null ? null : [-view.half + (2 * view.half * i) / (count - 1), d]));
    return points.some(Boolean) ? { points, region } : null;
  }

  /**
   * The top of a sinking plate across the 3D block as one smooth depth surface: { region, grid }, or null when there is
   * none. Depths are read on a coarse grid, the gaps between contours are joined up, and the result is refined.
   */
  function slabGrid() {
    if (view.slabGrid !== undefined) return view.slabGrid;
    const slabs = slabsIfLoaded();
    if (!slabs) {
      if (!slabAsked) {
        slabAsked = true;
        loadSlabs().then(() => mode === '3d' && selected && refresh({})).catch(() => {});
      }
      return null;
    }
    const { box, origin } = view;
    const subset = { regions: slabs.regions, lines: linesNear(slabs, origin.pointAt(0, 0), box * 1.5 + 100) };
    view.slabGrid = null;
    if (!subset.lines.length) return null;
    const n = 14;
    let region = null;
    const coarse = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => {
      const found = slabDepthAt(subset, origin.pointAt(-box + (2 * box * i) / n, -box + (2 * box * j) / n));
      if (!found || found.depth > SLAB_SHOWN_KM) return null;
      region ??= found.region;
      return found.depth;
    }));
    const filled = fillSlabGrid(coarse, Math.ceil(n * 0.45));
    if (!filled) return null;
    // Refine to a finer grid by blending between the coarse points.
    const m = 28;
    const fine = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => {
      const [u, v] = [(i / m) * n, (j / m) * n];
      const [i0, j0] = [Math.min(n - 1, Math.floor(u)), Math.min(n - 1, Math.floor(v))];
      const corners = [filled[i0][j0], filled[i0 + 1][j0], filled[i0][j0 + 1], filled[i0 + 1][j0 + 1]];
      if (corners.some((c) => c === null)) return null;
      const [fu, fv] = [u - i0, v - j0];
      return corners[0] * (1 - fu) * (1 - fv) + corners[1] * fu * (1 - fv) + corners[2] * (1 - fu) * fv + corners[3] * fu * fv;
    }));
    view.slabGrid = { region, grid: fine };
    return view.slabGrid;
  }

  /** A sentence about the plate in the picture, or null. */
  function plateExplainer() {
    const info = view?.plate;
    if (!info) return null;
    const depths = (info.points ?? []).filter(Boolean).map((p) => p[1]);
    const range = depths.length ? ` Along this cut its top is about ${distanceText(Math.min(...depths), unit())} to ${distanceText(Math.max(...depths), unit())} underground.` : '';
    const name = info.name ?? sinkingPlate(info.region).name;
    return `The slate-blue slab is the ${name}, sliding down beneath its neighbour. Plates are giant pieces of Earth's outer shell. Faults are small cracks inside a plate.${range}`;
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

  function update({ fresh = false, reframe = false, ratio = 1 } = {}) {
    if (!view) return;
    if (mode === '3d') {
      block.render(blockModel(), { fresh, reframe, ratio });
      syncZoomButtons();
      return;
    }
    const { portion, shape, heading, frame, feature } = view;
    const near = nearbyQuakes();
    const plate = slabProfile();
    slabLabel.hidden = !plate;
    view.plate = plate;
    if (fresh) {
      // Home framing: the fault and the quakes close by.
      const homeHalf = Math.ceil(Math.max(portion.length / 2, autoHalfWidth(shape)) * 1.2);
      const deepest = Math.max(shape.lowerBest ?? 0, ...near.filter((q) => Math.abs(q.x) <= homeHalf).map((q) => q.quake.depth));
      view.home = { x0: -homeHalf, x1: homeHalf, depth: Math.min(DEEP_KM, Math.max(15, Math.ceil((deepest * 1.2) / 5) * 5)) };
      // Where a plate sinks beneath the cut, the picture goes deep enough to show it.
      if (plate && slabToggle.checked) {
        const span = Math.min(view.half, PLATE_REACH_KM);
        const deepest_ = Math.max(...plate.points.filter((p) => p && Math.abs(p[0]) <= span).map((p) => p[1]), 0);
        // The picture takes in where the plate begins to dive, with some open ocean beyond it.
        const shape_ = plateShape(plate.points);
        let [x0, x1] = [-span, span];
        if (shape_) {
          if (shape_.down > 0) x0 = Math.max(-view.half, Math.min(x0, shape_.trench - 90));
          else x1 = Math.min(view.half, Math.max(x1, shape_.trench + 90));
        }
        view.home = { x0, x1, depth: Math.max(view.home.depth, Math.min(SLAB_SHOWN_KM, Math.ceil((deepest_ * 1.1) / 5) * 5)) };
      }
    }
    canvas.render({
      home: view.home, name: feature.properties.name || 'Unnamed fault', fault: feature.properties, shape,
      strike: frame.strike, heading, length: portion.total, quakes: near,
      crustBase: view.crustBase,
      others: view.others.filter((hit) => !isHidden(hit.feature)).map((hit) => ({ ...hit, focus: simple() && hit.feature === focused })), showFault: !isHidden(feature), simple: simple(), unit: unit(),
      ends: [compassName(heading + 180), compassName(heading)],
      elevation: ground?.grid ? undefined : ground, plates: plateModel(), trueScale: trueScale.checked,
      slab: slabToggle.checked ? plate : null,
    }, { fresh });
  }

  /** The text above the picture, which follows what is in view. */
  function describe() {
    const { portion, shape, feature } = view;
    title.textContent = `${feature.properties.name || 'Unnamed fault'} · ${+portion.length.toFixed(1)} of ${+portion.total.toFixed(1)} km mapped`;
    const block3d = mode === '3d';
    const plates = block3d ? null : plateModel();
    const focusQuake = selected.quake;
    const centred = focusQuake ? `Centred on ${selected.chosenQuake ? "the earthquake you selected" : "the newest earthquake in view"}, magnitude ${+focusQuake.mag.toFixed(1)}${focusQuake.place ? `, ${focusQuake.place}` : ""}. ` : "";
    if (simple()) {
      title.textContent = feature.properties.name || 'Unnamed fault';
      note.textContent = centred + [summaryText(seen.shown, shape.drawable ? seen.onPlane : null), view.plate && slabToggle.checked ? `The slate-blue slab is the ${view.plate.name ?? 'plate'} sinking beneath here.` : '', block3d ? `Showing about ${distanceText(view.box * 2, unit())} across.` : ''].filter(Boolean).join(' ');
      note.title = note.textContent;
      return;
    }
    note.textContent = centred + [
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
    L.polyline(line, { ...style, color: cssVar('--fault-selected'), weight: 18, opacity: 0.22 }).addTo(shapes);
    L.polyline(line, { ...style, color: cssVar('--fault-selected'), weight: 6, opacity: 1 }).addTo(shapes);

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
      const off = features.filter((f) => !faultOn(f)).length;
      input.checked = off < features.length;
      input.indeterminate = off > 0 && off < features.length;
    };
    input.addEventListener('change', () => {
      for (const f of features) setFault(f, input.checked);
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
        found.set(feature, Math.round(view.away.get(feature) ?? 0));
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

  /** A button that centres the view on a fault from the list. */
  function centreButton(feature) {
    const go = el('button', 'fault-centre', 'Centre the view on this fault');
    go.type = 'button';
    go.addEventListener('click', () => recenterOn(feature));
    return go;
  }

  /** The faults the side panel lists: in 3D the nearest few, and any that are drawn. */
  const listed = (others) => (mode === '3d' ? [...others].filter(([feature], i) => i < 25 || faultOn(feature)) : [...others]);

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
        length: p.plateBoundary ? null : faultStretch(feature, 0, Infinity).total,
        speed: rate ? (rate.best ?? rate.min ?? rate.max) : null,
        bottom: faultShape(p).lowerBest,
        plates: chosen && split && Math.abs(split.x) <= PLATE_SNAP_KM ? [split.left, split.right] : null,
      }, unit());
      const box = el('details', 'fault-card');
      box.open = chosen ? focused === null : focused === feature;
      const summary = el('summary');
      const where = chosen ? (p.plateBoundary ? 'The plate boundary you chose' : 'The fault you chose') : `${distanceText(away, unit())} away`;
      summary.append(el('span', 'fault-name', name), el('span', 'fault-where', [where, plainMovement(p.slip_type)].filter(Boolean).join(' · ')));
      box.append(summary, ...(chosen ? [] : [centreButton(feature)]), ...facts.map((fact) => el('p', 'fact', fact)));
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
    const explain = plateExplainer();
    const items = [cardsTitle(), el('p', 'muted', 'Check a box to show a fault. Tap its name to learn about it.'), ...(explain ? [el('p', 'plate-note', explain)] : []), entry(view.feature, null)];
    if (others.size) {
      const all = el('label', 'switch fault-all');
      all.append(visibilityBox([...others.keys()], 'Show or hide all other faults'), `Show other faults (${others.size})`);
      items.push(all, ...listed(others).map(([feature, away]) => entry(feature, away)));
      const rest = others.size - listed(others).length;
      if (rest > 0) items.push(el('p', 'muted', `${rest} more faults are drawn as faint lines. Click one in the picture to show it.`));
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
      if (feature !== view.feature) box.append(centreButton(feature));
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
    const explain = plateExplainer();
    const items = [...(explain ? [el('p', 'plate-note', explain)] : []), card(view.feature, true, view.feature.properties.name || 'Unnamed fault')];
    // Nearest to the chosen fault first.
    const nearby = neighbours();
    if (nearby.size) {
      const heading = el('label', 'switch fault-all');
      heading.append(visibilityBox([...nearby.keys()], 'Show or hide all other faults'), `Other faults (${nearby.size}, thin lines), nearest first`);
      items.push(heading);
      for (const [feature, away] of listed(nearby)) {
        const name = feature.properties.name || 'Unnamed fault';
        items.push(card(feature, false, `${name} · ${away} km away`));
      }
      if (nearby.size > listed(nearby).length) items.push(el('p', 'muted', `${nearby.size - listed(nearby).length} more faults are drawn as faint lines. Click one in the picture to show it.`));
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
    cards.replaceChildren(cardsTitle(), el('p', 'muted', 'Check a box to show that fault in the picture.'), ...items);
  }

  let mapBefore = null; // where the map was before the Underground View zoomed it, so closing can put it back
  /** Zooms the map so the selected stretch fills it from edge to edge. */
  function frameStretch(portion, extra = selected?.focus) {
    mapBefore ??= { center: leaflet.getCenter(), zoom: leaflet.getZoom() };
    const bounds = L.latLngBounds([...portion.points, ...(extra ? [extra] : [])].map((p) => latLng(p, portion.center.lon)));
    // Allow in-between zoom levels, or the fit would round down and leave it small.
    const snap = leaflet.options.zoomSnap;
    leaflet.options.zoomSnap = 0;
    // Just enough margin for the name tag above, and the map credit line below.
    leaflet.fitBounds(bounds, { paddingTopLeft: [16, 36], paddingBottomRight: [16, 28], maxZoom: 15, animate: false });
    leaflet.options.zoomSnap = snap;
  }

  /** How far the cut must reach to take in a plate sinking beneath this fault, or 0 when there is none. */
  function plateReach(center = view.portion.center, heading = view.heading) {
    const slabs = slabsIfLoaded();
    if (!slabs || !slabToggle.checked) return 0;
    const subset = { regions: slabs.regions, lines: linesNear(slabs, center, PLATE_REACH_KM + 100) };
    if (!subset.lines.length) return 0;
    const spots = pointsAlong(crossLine(center, heading, PLATE_REACH_KM), 41);
    return spots.some((spot) => slabDepthAt(subset, spot)) ? PLATE_REACH_KM : 0;
  }

  /** Rebuilds the view after a pick, a handle drag, or a need for more ground. */
  async function refresh({ fresh = false, fit = false, reframe = false, ratio = 1 } = {}) {
    if (!selected) return;
    pin();
    clearTimeout(widen);
    request?.abort();
    const controller = (request = new AbortController());
    const previous = view;
    view = buildView();
    view.home = previous?.home;
    // Where a plate sinks beneath the fault, the cut is made long enough to show it.
    if (fresh && mode !== '3d') {
      const reach = plateReach();
      if (reach > selected.half) {
        selected.half = reach;
        view = buildView();
        view.home = previous?.home;
      }
    }
    const key = JSON.stringify([mode, view.samples[0], view.samples.at(-1), view.samples.length, view.half, view.center]);
    const known = elevations.get(key);
    // Until new terrain arrives, keep showing the old, if it is for the same line.
    if (known) ground = known;
    else if (fresh || !previous || previous.box !== view.box || JSON.stringify(previous.center) !== JSON.stringify(view.center)) ground = undefined;
    if (fresh) seen = null;
    panel.hidden = !visible;
    map.resize();
    update({ fresh, reframe, ratio });
    drawShapes();
    placeHandles();
    if (fit) frameStretch(view.portion);
    listFaults();
    if (known) {
      if (mode === '3d') wantImagery(key, view.samples);
      return;
    }
    const current = view;
    const [from, to] = [-current.half, current.half];
    const grid = mode === '3d';
    // The pictures do not depend on the heights, so they load alongside them.
    if (grid) wantImagery(key, current.samples);
    try {
      const values = await fetchElevation(current.samples, anySignal(controller.signal, 45e3));
      const loaded = { from, to, values, grid, key };
      elevations.set(key, loaded);
      if (current !== view) return;
      ground = loaded;
    } catch {
      if (current !== view) return;
      ground ??= null;
    }
    update();
  }

  /** Starts loading satellite pictures for a block, a rough one first, and draws each as soon as it arrives. */
  function wantImagery(key, points) {
    if (!satelliteToggle.checked || pictures.has(key)) return;
    const entry = { imagery: null };
    pictures.set(key, entry);
    if (pictures.size > 8) pictures.delete(pictures.keys().next().value);
    const show = (mosaic) => {
      if (!mosaic) return;
      entry.imagery = mosaic;
      if (ground?.key === key && mode === '3d') update();
    };
    // Its own time limit: a newer search for terrain must not cancel pictures this block still needs.
    loadImagery(points, AbortSignal.timeout(45e3), show).then(show, () => {}).finally(() => {
      if (!entry.imagery) pictures.delete(key);
    });
  }

  /** Starts over on the selected stretch, framed at home. */
  function open({ fit = false } = {}) {
    const shape = faultShape(selected.feature.properties);
    selected.half = Math.min(MAX_HALF_KM, Math.max(autoHalfWidth(shape) * 2, Math.ceil(stretch().length * 0.8)));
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
    // While the Underground View is on, a plate boundary can be picked too, when no fault is under the pointer.
    if (!hit && (picking || selected)) {
      const edge = boundaryUnder(event.latlng);
      if (edge) return choose(edge, { boundary: true });
    }
    if (!hit) return;
    // After pressing Underground View, the click picks the fault. Otherwise it opens a card about it.
    if (picking) return choose(hit);
    showFaultCard(hit, event.latlng);
  });

  /** The outline of every plate, one line each, as pickable "faults". */
  function boundariesFrom(plates) {
    boundaryFeatures ??= plates.flatMap((plate) => (plate.geometry.type === 'Polygon' ? [plate.geometry.coordinates] : plate.geometry.coordinates)
      .map(([outer]) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: outer },
        properties: { plateBoundary: true, plate: plate.properties.PlateName, name: `${plate.properties.PlateName} plate boundary` },
      })));
    return boundaryFeatures;
  }

  /** A plate boundary under a map position, as a pick with the plates on both sides named, or null. */
  function boundaryUnder(latlng) {
    if (!data?.plates) return null;
    const at = { lat: latlng.lat, lon: wrap(latlng.lng) };
    const km = (PICK_PIXELS * 40075 * Math.cos((at.lat * Math.PI) / 180)) / (256 * 2 ** leaflet.getZoom());
    const hit = nearestFault(at, boundariesFrom(data.plates), Math.max(km, 3));
    if (!hit) return null;
    const coords = hit.feature.geometry.coordinates;
    const frame = makeSection(hit.point, { lat: hit.point.lat, lon: hit.point.lon + 1 });
    const [a, b] = [frame.toXY({ lon: coords[hit.segment][0], lat: coords[hit.segment][1] }), frame.toXY({ lon: coords[hit.segment + 1][0], lat: coords[hit.segment + 1][1] })];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const [nx, ny] = [-(b.y - a.y) / length, (b.x - a.x) / length];
    const sides = [-1, 1].map((k) => plateAt(frame.pointAt(k * nx * 15, k * ny * 15), data.plates));
    const mine = hit.feature.properties.plate;
    const other = sides.find((name) => name && name !== mine);
    const name = other ? `${mine} / ${other} plate boundary` : `${mine} plate boundary`;
    return { ...hit, feature: { ...hit.feature, properties: { ...hit.feature.properties, name } } };
  }

  /** While the Underground View is on, every plate boundary is drawn, so one can be picked. */
  function syncBoundaries() {
    boundaryLayer.clearLayers();
    if (!picking && !selected) return;
    map.plateData().then((plates) => {
      if (!picking && !selected) return;
      boundaryLayer.clearLayers();
      for (const feature of boundariesFrom(plates.features)) {
        // The outlines are cut along the date line; those cuts are not boundaries.
        let run = [];
        const finish = () => {
          if (run.length > 1) L.polyline(run, { color: BOUNDARY_COLOR, weight: 3, opacity: 0.8, dashArray: '9 6', interactive: false }).addTo(boundaryLayer);
          run = [];
        };
        for (const [lon, lat] of feature.geometry.coordinates) {
          const last = run.at(-1);
          if (last && (Math.abs(lon - last[1]) > 180 || (Math.abs(lon) > 179.9 && Math.abs(last[1]) > 179.9))) finish();
          run.push([lat, lon]);
        }
        finish();
      }
    }).catch(() => {});
  }

  /** Opens the Underground View on a fault, at the part of it that was clicked. */
  function choose(hit, { boundary = false, quake = null, chosenQuake = false } = {}) {
    leaflet.closePopup();
    const portion = faultPortion(hit, FIRST_STRETCH_KM);
    selected = { feature: hit.feature, start: portion.start, end: portion.end };
    // Opened on an earthquake: the picture is centred on it, and the fault is the one nearest to it.
    if (quake) Object.assign(selected, { focus: { lat: quake.lat, lon: quake.lon }, quake, chosenQuake });
    focused = null;
    forced.on.clear();
    forced.off.clear();
    // A fault opens on the fault itself. A plate boundary opens at plate scale, looking across it.
    blockLevel = boundary ? Infinity : 0;
    if (boundary) {
      mode = '3d';
      for (const other of views.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other.dataset.viewFault === '3d'));
    }
    // A newly picked fault is always shown.
    hidden.delete(hit.feature);
    setPicking(false);
    syncBoundaries();
    open({ fit: true });
  }

  /** A card about the clicked fault, with a button for the Underground View. */
  function showFaultCard(hit, latlng) {
    const p = hit.feature.properties;
    const box = el('div', 'popup');
    box.append(el('strong', null, p.name || 'Unnamed fault'));
    const moves = plainMovement(p.slip_type);
    if (moves) box.append(el('div', 'muted', moves));
    const rate = parseTriple(p.net_slip_rate);
    const facts = faultFacts({
      meanings: movementMeanings(p.slip_type).map((m) => m.long),
      length: faultStretch(hit.feature, 0, Infinity).total,
      speed: rate ? (rate.best ?? rate.min ?? rate.max) : null,
      bottom: faultShape(p).lowerBest,
      plates: null,
    }, unit());
    // A short card first; the rest is one tap away.
    const when = el('p', 'when');
    box.append(when);
    const more = el('details', 'more-facts');
    more.append(el('summary', null, 'More about this fault'), ...facts.map((fact) => el('p', null, fact)));
    const recent = el('div');
    more.append(recent);
    box.append(more);
    const actions = el('div', 'popup-actions');
    const open_ = el('button', 'primary', 'Underground View');
    open_.type = 'button';
    open_.addEventListener('click', () => choose(hit));
    actions.append(open_);
    box.append(actions);
    const popup = L.popup({ maxWidth: 300, autoPanPadding: [12, 12] }).setLatLng(latlng).setContent(box).openOn(leaflet);
    // For U.S. faults, the USGS fault database adds when the fault last moved.
    loadRecentFaults().then((list) => {
      const at = { lat: latlng.lat, lon: wrap(latlng.lng) };
      const reach = (PICK_PIXELS * 40075 * Math.cos((at.lat * Math.PI) / 180)) / (256 * 2 ** leaflet.getZoom());
      const match = faultsNear(list, at, Math.max(reach, 3))[0];
      if (match && popup.isOpen()) {
        when.textContent = lastMoved(match);
        recent.replaceChildren(...recentFacts(match));
        popup.update();
      }
    }).catch(() => {});
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && picking) setPicking(false);
  });
  /** The newest earthquake with a depth inside the map's view, or null. */
  function latestInView() {
    const bounds = leaflet.getBounds();
    const inside = (q) => [0, -360, 360].some((k) => bounds.contains([q.lat, q.lon + k]));
    return quakes.filter((q) => q.depth !== null && inside(q)).reduce((best, q) => (!best || q.time > best.time ? q : best), null);
  }

  /** The fault with the most of its length inside the map's view, as a pick at the middle of that length, or null. */
  function dominantInView(features) {
    const bounds = leaflet.getBounds();
    let best = null;
    for (const feature of features) {
      const coords = feature.geometry.coordinates;
      const inside = [];
      let km = 0;
      for (let i = 0; i < coords.length; i++) {
        const [lon, lat] = coords[i];
        if (![0, -360, 360].some((k) => bounds.contains([lat, lon + k]))) continue;
        inside.push(i);
        if (i && inside.at(-2) === i - 1) {
          const [lon0, lat0] = coords[i - 1];
          km += Math.hypot((lon - lon0 + 540) % 360 - 180, lat - lat0) * 111;
        }
      }
      if (inside.length && (!best || km > best.km)) best = { feature, km, inside };
    }
    if (!best) return null;
    const index = best.inside[best.inside.length >> 1];
    const segment = Math.min(index, best.feature.geometry.coordinates.length - 2);
    const [lon, lat] = best.feature.geometry.coordinates[index];
    return { feature: best.feature, segment, distance: 0, point: { lat, lon } };
  }

  /**
   * The fault an earthquake most likely belongs to, as a pick, or the nearest fault when none stands out. This is the
   * same weighing the 3D picture makes: how close each fault plane is against how well the place is known, and the
   * USGS focal mechanism when there is one.
   */
  async function attributedFault(quake) {
    const spot = { lat: quake.lat, lon: quake.lon };
    const nearest = nearestFault(spot, data.features, FOCUS_REACH_KM);
    if (!nearest) return null;
    try {
      if (quake.source !== 'EMSC' && !details.has(quake.id)) {
        asked.add(quake.id);
        details.set(quake.id, await fetchDetail(quake.id, AbortSignal.timeout(4e3)));
      }
      const origin = makeSection(spot, { lat: spot.lat, lon: spot.lon + 1 });
      const found = faultsInBlock(null, origin, FOCUS_REACH_KM);
      // The keys follow otherCandidates, which numbers each fault as it first appears.
      const byKey = new Map();
      for (const { feature } of found) if (![...byKey.values()].includes(feature)) byKey.set(`f${byKey.size}`, feature);
      const point = [0, 0, -quake.depth];
      const ranked = rankFaults(otherCandidates(found).map((c) => ({ ...c, ref: c, distanceKm: distanceToFault(c.surface, point) })), details.get(quake.id) ?? null);
      const feature = ranked.label === 'unattributed' ? null : byKey.get(ranked.top?.key);
      return feature ? nearestFault(spot, [feature], 5000) ?? nearest : nearest;
    } catch {
      return nearest;
    }
  }

  /** Opens the Underground View at once: on the newest earthquake in view, else on the fault that dominates the view. */
  async function openHere() {
    try {
      const [faults, plates, motion] = await Promise.all([map.faultData(), map.plateData(), map.motionData()]);
      data = { features: faults.features, plates: plates.features, motion };
    } catch (err) {
      return setStatus(err.message, true);
    }
    // An earthquake picked in the list or on the map comes first; otherwise the newest one in view.
    const picked = selectedQuake();
    const quake = picked && picked.depth !== null ? picked : latestInView();
    const near = quake ? await attributedFault(quake) : null;
    const hit = near ?? dominantInView(data.features);
    if (!hit) return setStatus('No mapped fault in view. Move or zoom the map to a fault.', true);
    choose(hit, { quake: near ? quake : null, chosenQuake: Boolean(near && quake === picked) });
  }

  /** Centres the Underground View on another fault, at the part of it nearest to what is shown now. */
  function recenterOn(feature) {
    const hit = view && nearestFault(view.center, [feature], 5000);
    if (hit) choose(hit);
  }

  pickButton.addEventListener('click', () => {
    // While the view is open, the button turns it off.
    if (picking || selected) return close();
    // The faults are needed on the map, and the view opens at once, with no fault to pick first.
    if (!faultsToggle.checked) faultsToggle.click();
    openHere();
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
    syncBoundaries();
    shapes.clearLayers();
    handles.clearLayers();
    endHandles = [];
    map.dimFaults(false);
    panel.hidden = true;
    map.resize();
    if (mapBefore) {
      leaflet.setView(mapBefore.center, mapBefore.zoom, { animate: false });
      mapBefore = null;
    }
  }
  closeButton.addEventListener('click', close);
  // On a phone the controls fold away, so the picture can have nearly the whole screen.
  const controlsToggle = panel.querySelector('#section-controls');
  controlsToggle.addEventListener('click', () => {
    const folded = panel.classList.toggle('controls-collapsed');
    controlsToggle.setAttribute('aria-expanded', String(!folded));
  });
  // The map above the Underground View is out of the way, to give the view the whole height; this brings it back.
  const mapToggle = panel.querySelector('#section-map');
  mapToggle.addEventListener('click', () => {
    const shown = panel.parentElement.classList.toggle('map-shown');
    mapToggle.setAttribute('aria-pressed', String(shown));
    mapToggle.textContent = shown ? 'Hide map' : 'Show map';
    map.resize();
    if (shown && selected) frameStretch(view?.portion ?? selected);
  });
  views.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    mode = button.dataset.viewFault;
    for (const other of views.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
    if (selected) open();
  });
  const zoomOut = panel.querySelector('#block-out');
  const zoomIn = panel.querySelector('#block-in');
  const stepLabel = panel.querySelector('#block-step');
  /** Steps the 3D block to a bigger or smaller piece of ground. */
  function zoomBlock(step) {
    if (!selected || !view || mode !== '3d') return;
    const before = view.steps[view.level].half;
    blockLevel = Math.max(0, Math.min(view.steps.length - 1, view.level + step));
    // The new block first appears at the size the old one had, then eases to its own.
    refresh({ reframe: true, ratio: view.steps[blockLevel].half / before });
  }
  function syncZoomButtons() {
    if (!view) return;
    const [smaller, bigger] = [view.steps[view.level - 1], view.steps[view.level + 1]];
    zoomIn.disabled = !smaller;
    zoomOut.disabled = !bigger;
    zoomIn.title = smaller ? `Zoom in to the ${smaller.name} step, about ${distanceText(smaller.half * 2, unit())} across` : 'This is the closest step';
    zoomOut.title = bigger ? `Zoom out to the ${bigger.name} step, about ${distanceText(bigger.half * 2, unit())} across` : 'This is the widest step';
    stepLabel.textContent = `${view.steps[view.level].name} · step ${view.level + 1} of ${view.steps.length}`;
  }
  zoomOut.addEventListener('click', () => zoomBlock(1));
  zoomIn.addEventListener('click', () => zoomBlock(-1));
  trueScale.addEventListener('change', () => update({ fresh: true }));
  exaggeration.addEventListener('change', () => update());
  surfaceToggle.addEventListener('change', () => update());
  satelliteOpacity.addEventListener('input', () => {
    try { localStorage.setItem('quakeDeck.satelliteOpacity', satelliteOpacity.value); } catch { /* kept until the page closes */ }
    update();
  });
  try { satelliteOpacity.value = localStorage.getItem('quakeDeck.satelliteOpacity') ?? satelliteOpacity.value; } catch { /* the default is used */ }
  satelliteToggle.addEventListener('change', () => {
    satelliteOpacity.disabled = !satelliteToggle.checked;
    if (satelliteToggle.checked && ground?.key && view) wantImagery(ground.key, view.samples);
    update();
  });
  slabToggle.addEventListener('change', () => (mode === '3d' ? update() : refresh({ fresh: true })));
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
    /** For the automated checks: what the 2D and 3D pictures each use for the same earthquakes. */
    debug() {
      if (!view) return null;
      const two = new Map(nearbyQuakes().map((q) => [q.quake.id, q]));
      const model = blockModel();
      const three = new Map(model.quakes.map((q) => [q.quake.id, q]));
      const ids = new Set([...two.keys(), ...three.keys()]);
      const dense = pointsAlong(view.portion.points, 2000);
      const R = 6371.0088;
      const hav = (p, q) => {
        const h = Math.sin(((q.lat - p.lat) * RAD) / 2) ** 2 + Math.cos(p.lat * RAD) * Math.cos(q.lat * RAD) * Math.sin(((q.lon - p.lon) * RAD) / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
      };
      return {
        stretchKm: view.portion.length, half2D: view.half, box3D: view.box, level: view.level,
        quakes: [...ids].map((id) => {
          const q = (two.get(id) ?? three.get(id)).quake;
          const at = relativeToFault(view.portion.points, q);
          return {
            id, mag: q.mag, depth: q.depth, lat: q.lat, lon: q.lon,
            trueKm: Math.min(...dense.map((p) => hav(p, q))),
            along: at ? at.u : null, acrossFromTrace: at ? at.d : null,
            in2D: two.has(id), x2D: two.get(id)?.x ?? null, plane2D: two.get(id)?.fromPlane ?? null,
            in3D: three.has(id), label: three.get(id)?.attr?.label ?? null, top: three.get(id)?.attr?.top?.name ?? null, onFault: three.get(id)?.onFault ?? null, east: three.get(id)?.east ?? null, north: three.get(id)?.north ?? null, plane3D: three.get(id)?.fromPlane ?? null,
          };
        }),
      };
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
