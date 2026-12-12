import {
  MAX_EVENTS, KM_PER_MILE, timeWindows, unionWindow, inWindow, parseMagnitude, buildQueryUrl,
  parseQuakes, buildEmscUrl, parseEmsc, mergeQuakes, distanceKm, normalizePostalCode, depthClass, localDate, localDateHour, parseHome, parsePoint, QUERY_URL,
} from './core.mjs';
import { el, magText, shortTime, fullTime, anySignal, dataUrl } from './format.mjs';
import { isDark, setTheme, onThemeChange } from './theme.mjs';
import { createMap } from './map.mjs';
import { createActivityCard } from './activity-card.mjs';
import { quakeCard } from './quake-card.mjs';
import { createChart } from './chart.mjs';
import { createPlayer } from './playback.mjs';
import { createSection } from './section.mjs';
import { MAJOR_FAULTS, findMajorFault, searchBox } from './major-faults.mjs';
import { nearestFault, lonDelta } from './section-core.mjs';
import { createResizer } from './resize.mjs';
import { loadSlabs } from './extra-data.mjs';
import { encodeView, decodeView } from './view-link.mjs';
import { agoText } from './plain.mjs';
import { setupInstall } from './pwa.mjs';

const LIST_LIMIT = 1000;
const REFRESH_MS = 60e3;
const $ = (id) => document.getElementById(id);

const state = { view: 'map', quakes: [], windows: null, area: null, unit: 'mi', selected: null, latestId: null, query: null };
const postalCache = new Map();
// "My location" is a stand-in country: the hidden code field then holds the coordinates.
const HERE = 'here';
let request = null;

const map = createMap($('map'), {
  onSelect: select,
  // What distances are measured from, for the earthquake card.
  context: () => ({
    unit: state.unit,
    from: state.area && (state.area.features ? `the ${state.area.label}` : state.area.label),
  }),
});
const chart = createChart($('chart'), {
  onSelect: select,
  card: (quake) => quakeCard(quake, {
    unit: state.unit,
    from: state.area && (state.area.features ? `the ${state.area.label}` : state.area.label),
  }),
});
const player = createPlayer({
  map, playButton: $('play'), stopButton: $('stop'), slider: $('scrub'), speed: $('speed'), readout: $('rate'),
  onFrame: (frame) => section?.setReplay(frame),
});
var section = createSection({
  map,
  unit: () => $('unit').value,
  // The same plain-language card as on the map.
  card: (quake) => quakeCard(quake, {
    unit: $('unit').value,
    from: state.area && (state.area.features ? `the ${state.area.label}` : state.area.label),
  }),
  setStatus: (text, isError) => setStatus(text, isError),
  elements: {
    panel: $('section'), plot: $('section-plot'), cards: $('section-cards'), title: $('section-title'),
    note: $('section-note'), pickButton: $('depth-view'), faultsToggle: $('faults'), hint: $('pick-hint'),
    views: $('section-views'),
    trueScale: $('section-true'), closeButton: $('section-close'), exaggeration: $('section-tall'),
    surfaceToggle: $('section-surface'), slabToggle: $('section-slab'), slabLabel: $('section-slab-label'), detailsToggle: $('section-details'),
  },
});

const activity = createActivityCard({
  card: $('activity'),
  onShow: showQuake,
  onDismiss: () => setStatus('Banner removed. Search again to bring it back.'),
  onResize: () => map.resize(),
});

/** Shows one quake on the map, even if the filters would leave it out. */
function showQuake(quake) {
  state.shared = state.quakes.find((q) => q.id === quake.id) ?? quake;
  if (state.view !== 'map') setView('map');
  else render();
  select(quake.id, 'list');
}

/** Where to search: 'everywhere', 'place' (a postal code or my location) or 'fault'. */
let placeMode = 'everywhere';

function readFilters() {
  // Typed into a field while "Everywhere" is chosen (or set by a script): that choice wins.
  if (placeMode === 'everywhere' && $('postal').value.trim() !== '') setPlaceMode('place');
  // A filter is active once something is entered for it, and only the chosen kind of place counts.
  return {
    fault: { id: placeMode === 'fault' ? $('major').value : '', distance: Number($('fault-distance').value), unit: $('unit').value },
    postal: {
      enabled: placeMode === 'place' && $('postal').value.trim() !== '',
      country: $('country').value,
      code: $('postal').value,
      radius: Number($('radius').value),
      unit: $('unit').value,
    },
    magnitude: {
      enabled: $('mag-min').value !== '' || $('mag-max').value !== '',
      min: $('mag-min').value,
      max: $('mag-max').value,
    },
    time: {
      enabled: $('preset').value !== '',
      preset: $('preset').value,
      start: localDateHour($('start-date').value, $('start-hour').value),
      end: localDateHour($('end-date').value, $('end-hour').value),
      endNow: $('end-now').checked,
    },
  };
}

/** The area around a major fault system, from the fault dataset. */
async function faultArea(choice) {
  const entry = findMajorFault(choice.id);
  if (!entry) return null;
  if (!(choice.distance > 0)) throw new Error('The distance from the fault must be larger than zero.');
  const features = (await map.faultData()).features.filter(entry.match);
  if (!features.length) throw new Error(`The ${entry.name} is not in the fault data. Run "npm run faults" and restart.`);
  const radiusKm = choice.distance * (choice.unit === 'mi' ? KM_PER_MILE : 1);
  return { features, radiusKm, box: searchBox(features, radiusKm), label: entry.name, distance: `${choice.distance} ${choice.unit}` };
}

/** Keeps the quakes near the fault, placed on the same side of the date line as its trace. */
function nearFault(quakes, area) {
  return quakes.filter((q) => {
    const hit = nearestFault(q, area.features, area.radiusKm);
    if (!hit) return false;
    q.distanceKm = hit.distance;
    q.lon = area.box.reference + lonDelta(q.lon, area.box.reference);
    return true;
  });
}

async function lookupArea(postal, signal) {
  if (!postal.enabled) return null;
  if (!(postal.radius > 0)) throw new Error('The search radius must be larger than zero.');
  const code = normalizePostalCode(postal.country, postal.code);
  const key = `${postal.country}/${code}`;
  if (!postalCache.has(key) && postal.country === HERE) {
    const point = parsePoint(code);
    if (!point) throw new Error('Your location is not available. Choose "Use my location" again.');
    postalCache.set(key, { ...point, label: 'your location' });
  }
  if (!postalCache.has(key)) {
    const res = await fetch(`https://api.zippopotam.us/${postal.country}/${encodeURIComponent(code)}`, { signal });
    if (res.status === 404) throw new Error(`Postal code "${postal.code.trim()}" was not found in the selected country.`);
    if (!res.ok) throw new Error(`Postal code lookup failed (HTTP ${res.status}).`);
    const place = (await res.json()).places?.[0];
    if (!place) throw new Error('Postal code lookup returned no location.');
    postalCache.set(key, {
      lat: Number(place.latitude),
      lon: Number(place.longitude),
      label: [place['place name'], place['state abbreviation'] || place.state].filter(Boolean).join(', '),
    });
  }
  const radiusKm = postal.radius * (postal.unit === 'mi' ? KM_PER_MILE : 1);
  // The USGS API accepts at most half the Earth's circumference.
  return { ...postalCache.get(key), radiusKm: Math.min(radiusKm, 20001.6) };
}

// The home location is kept in this browser's storage, so it needs no account.
const HOME_KEY = 'quakeDeck.home';
let home = null;
try {
  home = parseHome(localStorage.getItem(HOME_KEY));
} catch {
  // Storage is blocked: there is simply no saved home.
}

/** Shows only the home buttons that would change something. */
function syncHome() {
  const entered = $('postal').value.trim() !== '';
  const showing = home !== null && entered && $('country').value === home.country &&
    normalizePostalCode(home.country, $('postal').value) === home.code &&
    Number($('radius').value) === home.radius && $('unit').value === home.unit;
  $('home-set').hidden = !entered || showing;
  $('home-go').hidden = home === null || showing;
  $('home-clear').hidden = !showing;
  if (home) $('home-go').title = `${home.label}, within ${home.radius} ${home.unit}`;
}

/** Switches the place fields between a postal code and the device's location. */
function setPlace(country) {
  const option = $('country').querySelector(`option[value="${HERE}"]`);
  if (country === HERE && !option) $('country').prepend(new Option('My location', HERE));
  if (country !== HERE) option?.remove();
  $('country').value = country;
  $('postal').hidden = country === HERE;
}

/** Shows the fields for the chosen kind of place. */
function setPlaceMode(mode) {
  placeMode = mode;
  const radio = document.querySelector(`input[name="place-mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  $('place-fields').hidden = mode !== 'place';
  $('fault-fields').hidden = mode !== 'fault';
}

/** Picking a kind of place searches at once when there is something to search for, or else asks for it. */
function choosePlaceMode(mode) {
  setPlaceMode(mode);
  if (mode === 'everywhere') {
    if ($('country').value === HERE) setPlace('us');
    $('postal').value = $('major').value = '';
    syncHome();
    return search();
  }
  if (mode === 'place') {
    if ($('postal').value.trim()) return search();
    if (!$('postal').hidden) $('postal').focus();
    return;
  }
  if ($('major').value) {
    if (!$('faults').checked) $('faults').click();
    return search();
  }
  $('major').focus();
}

const MAG_PRESETS = ['', '2.5', '4.5', '6'];
const MAG_HINTS = {
  '': 'Every recorded quake. Most are too small to feel.',
  2.5: 'Often felt by people nearby.',
  4.5: 'Felt widely. Can cause damage near the center.',
  6: 'Strong. Can cause serious damage.',
};
let magCustom = false;

/** Marks the quick choices that match the fields, and shows the fields only for Custom. */
function syncChips() {
  const min = $('mag-min').value;
  const preset = $('mag-max').value === '' && MAG_PRESETS.find((v) => (v === '' ? min === '' : Number(min) === Number(v)));
  const mag = magCustom || preset === undefined || preset === false ? 'custom' : preset;
  for (const radio of document.querySelectorAll('input[name="mag-pick"]')) radio.checked = radio.value === mag;
  $('mag-custom').hidden = mag !== 'custom';
  $('mag-hint').textContent = mag === 'custom' ? 'Enter a range, then Search. Each whole step is about 32 times stronger.' : MAG_HINTS[mag];
  // "Today" also stands for the older "today" choice.
  const time = $('preset').value === 'today' ? '' : $('preset').value;
  for (const radio of document.querySelectorAll('input[name="time-pick"]')) radio.checked = radio.value === time;
}

/** How many filters the last search used, shown on the phone's Filters button. */
function showFilterCount(filters) {
  const count = [filters.fault.id || filters.postal.enabled, filters.magnitude.enabled, filters.time.enabled].filter(Boolean).length;
  renderPills(filters);
  $('filter-count').hidden = count === 0;
  $('filter-count').textContent = String(count);
  $('show-filters').setAttribute('aria-label', count ? `Filters, ${count} on` : 'Filters');
}

function useMyLocation() {
  const button = $('here');
  button.disabled = true;
  setStatus('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      button.disabled = false;
      setPlace(HERE);
      setPlaceMode('place');
      // Two decimals is about 1 km: close enough to search, without sending an exact address.
      $('postal').value = `${coords.latitude.toFixed(2)},${coords.longitude.toFixed(2)}`;
      postalCache.delete(`${HERE}/${$('postal').value}`);
      $('major').value = '';
      syncHome();
      closePanel('show-filters');
      search();
    },
    (err) => {
      button.disabled = false;
      const reason = err.code === err.PERMISSION_DENIED ? 'Location permission is off.' : 'Your location could not be found.';
      setStatus(`${reason} You can enter a postal code instead.`, true);
    },
    { timeout: 20e3, maximumAge: 300e3 },
  );
}

/** Puts the saved home into the filters. */
function applyHome() {
  setPlace(home.country);
  setPlaceMode('place');
  $('postal').value = home.code;
  $('radius').value = String(home.radius);
  $('unit').value = home.unit;
  $('fault-unit').value = home.unit;
  $('major').value = '';
  // Its position is saved too, so opening at home does not depend on the lookup service.
  postalCache.set(`${home.country}/${home.code}`, { lat: home.lat, lon: home.lon, label: home.label });
  syncHome();
}

async function saveHome() {
  const { postal } = readFilters();
  let area;
  try {
    // Looking it up first means only a postal code that exists gets saved.
    area = await lookupArea(postal, anySignal(new AbortController().signal, 30e3));
  } catch (err) {
    return setStatus(err instanceof TypeError ? 'Could not reach the server. Check your connection.' : err.message, true);
  }
  home = {
    country: postal.country, code: normalizePostalCode(postal.country, postal.code),
    radius: postal.radius, unit: postal.unit, label: area.label, lat: area.lat, lon: area.lon,
  };
  let kept = true;
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify(home));
  } catch {
    kept = false;
  }
  $('major').value = '';
  syncHome();
  await search();
  setStatus(kept ? `Home saved on this device: ${home.label}` : 'This browser blocks storage, so home is kept only until you close it.', !kept);
}

function forgetHome() {
  home = null;
  try {
    localStorage.removeItem(HOME_KEY);
  } catch {
    // Nothing was stored.
  }
  syncHome();
  setStatus('Home removed. Quake Deck will no longer open on it.');
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

/** Runs the current query. A background refresh keeps the map position. */
async function search({ background = false } = {}) {
  let filters, magnitude, windows;
  try {
    filters = background && state.query ? state.query : readFilters();
    magnitude = parseMagnitude(filters.magnitude);
    windows = timeWindows(filters.time);
  } catch (err) {
    return setStatus(err.message, true);
  }
  if (!background) writeLink(filters);
  request?.abort();
  const controller = (request = new AbortController());
  const signal = anySignal(controller.signal, 60e3);
  document.body.classList.add('loading');
  $('refresh').disabled = $('refresh-top').disabled = true;
  showCurrentFinish();
  setStatus('Loading earthquakes…');
  try {
    const area = (await faultArea(filters.fault)) ?? (await lookupArea(filters.postal, signal));
    const search_ = { window: unionWindow(windows), magnitude, area };
    // EMSC is a bonus: if it cannot be reached, the USGS list is still shown.
    const emscRequest = fetch(buildEmscUrl(search_), { signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then(parseEmsc);
    emscRequest?.catch(() => {});
    const res = await fetch(buildQueryUrl(search_), { signal });
    if (!res.ok) throw new Error(`USGS request failed (HTTP ${res.status}).`);
    const usgs = parseQuakes(await res.json());
    let emsc = [];
    let emscFailed = false;
    try {
      emsc = (await emscRequest) ?? [];
    } catch {
      emscFailed = !signal.aborted;
    }
    const received = emsc.length ? mergeQuakes(usgs, emsc) : usgs;
    let quakes = received;
    if (area?.features) quakes = nearFault(received, area);
    else if (area) for (const q of quakes) q.distanceKm = distanceKm(area, q);
    if (controller !== request) return;

    if (!background) state.shared = null;
    // Quakes that were not in the list a minute ago glow briefly.
    const before = new Set(state.quakes.map((q) => q.id));
    state.fresh = background && before.size ? new Set(quakes.filter((q) => !before.has(q.id)).map((q) => q.id)) : new Set();
    clearTimeout(state.freshTimer);
    state.freshTimer = setTimeout(() => { state.fresh = new Set(); }, 5000);
    Object.assign(state, { quakes, windows, area, unit: filters.postal.unit, query: filters, loadedAt: Date.now() });
    showFilterCount(filters);
    if (!quakes.some((q) => q.id === state.selected)) state.selected = null;
    map.setArea(area);
    activity.show(area, filters.postal.unit, !background);
    // The plate depth data adds a line to earthquake cards once it has arrived.
    loadSlabs().catch(() => {});
    render();
    if (!background) {
      // A hidden map has no size, so framing waits until it is shown.
      state.needsFrame = state.view !== 'map' || !$('map').clientWidth;
      if (!state.needsFrame) map.frame(area);
    }
    setLive();
    const parts = [`Updated ${new Date().toLocaleTimeString()}`];
    if (state.fresh.size) parts.push(`${state.fresh.size} new`);
    if (area) parts.push(area.features ? `within ${area.distance} of the ${area.label}` : `centered on ${area.label}`);
    if (res.headers.get('x-quake-offline')) parts.push('offline: showing the last data saved on this device');
    if (emscFailed) parts.push('EMSC could not be reached, so only USGS reports are shown');
    if (received.length >= MAX_EVENTS) parts.push(`showing only the newest ${MAX_EVENTS.toLocaleString()}; narrow the search`);
    setStatus(parts.join(' · '));
  } catch (err) {
    if (controller !== request) return;
    const message =
      err.name === 'TimeoutError' ? 'The request timed out. Try a narrower search.'
      : err instanceof TypeError ? 'Could not reach the server. Check your connection.'
      : err.message;
    setLive(true);
    setStatus(state.loadedAt ? `${message} Showing earlier results.` : message, true);
  } finally {
    if (controller === request) {
      document.body.classList.remove('loading');
      $('refresh').disabled = $('refresh-top').disabled = false;
    }
  }
}

function visibleQuakes() {
  if (!state.windows) return [];
  const quakes = state.quakes.filter((q) => inWindow(q, state.windows[state.view]));
  // A quake opened from a shared link stays on the map even if the filters would leave it out.
  const shared = state.view === 'map' ? state.shared : null;
  if (shared && !quakes.some((q) => q.id === shared.id)) quakes.push(shared);
  return quakes;
}

// Read before the first search, which rewrites the address to match its filters.
const sharedId = new URLSearchParams(location.search).get('quake');
const onWebsite = /^https?:$/.test(location.protocol);

/** Shows the quake named in a shared link (?quake=id). */
async function openShared() {
  const id = sharedId;
  if (!id || !/^[a-z0-9_-]{1,40}$/i.test(id)) return;
  try {
    const res = await fetch(`${QUERY_URL}?format=geojson&eventid=${id}`, { signal: anySignal(new AbortController().signal, 30e3) });
    if (!res.ok) throw new Error('not found');
    const [quake] = parseQuakes({ features: [await res.json()] });
    const listed = state.quakes.find((q) => q.id === quake.id);
    if (!listed && state.area && !state.area.features) quake.distanceKm = distanceKm(state.area, quake);
    state.shared = listed ?? quake;
    render();
    select(state.shared.id, 'list');
  } catch {
    setStatus('The shared earthquake could not be loaded.', true);
  }
}

function describeWindow() {
  const time = state.query.time;
  if (!time.enabled) return state.view === 'map' ? 'Today, since local midnight' : 'Past 24 hours';
  if (time.preset === 'custom') {
    const w = state.windows.map;
    return `${shortTime(w.start)} to ${w.end === null ? 'now' : shortTime(w.end)}`;
  }
  return $('preset').querySelector(`option[value="${time.preset}"]`).textContent;
}

/** 0 tiny, 1 small, 2 felt widely, 3 strong: one scale, so size reads the same everywhere. */
const magBand = (m) => (m === null || m < 2.5 ? 0 : m < 4.5 ? 1 : m < 6 ? 2 : 3);

/** A big card for the strongest earthquake in view, so the headline is visible before any setting. */
function renderHero(quakes) {
  const top = quakes.reduce((best, q) => (q.mag !== null && (!best || q.mag > best.mag) ? q : best), null);
  const hero = $('hero');
  hero.hidden = !top;
  if (!top) return;
  const details = [agoText(top.time), top.depth === null ? null : `${top.depth.toFixed(0)} km deep`];
  const badge = el('span', 'hero-mag', magText(top.mag));
  badge.dataset.band = String(magBand(top.mag));
  hero.replaceChildren(badge, el('span', 'hero-label', 'Strongest in view'), el('span', 'hero-place', top.place), el('span', 'hero-meta muted', details.filter(Boolean).join(' · ')));
  hero.onclick = () => showQuake(top);
}

const TIME_NAMES = { '': 'Today', today: 'Today', '24h': '24 hours', '7d': '7 days', '30d': '30 days', custom: 'Custom dates' };
/** The active filters as small tags, for a phone where the filter panel is closed. */
function renderPills(filters) {
  const mag = filters.magnitude;
  const strength = !mag.enabled || (mag.min === '' && mag.max === '') ? 'All sizes' : mag.max === '' ? `M ${mag.min}+` : `M ${mag.min === '' ? 0 : mag.min}–${mag.max}`;
  const where = filters.fault.id ? `Near the ${findMajorFault(filters.fault.id)?.name ?? 'fault'}`
    : filters.postal.enabled ? `${state.area?.label ?? filters.postal.code} · ${filters.postal.radius} ${filters.postal.unit}`
      : 'Worldwide';
  $('pills').replaceChildren(...[where, strength, TIME_NAMES[filters.time.enabled ? filters.time.preset : '']].map((t) => el('span', 'pill', t)));
}

/** What to say when nothing matches, with one tap to widen the search. */
function emptyState() {
  const box = el('li', 'quiet');
  const q = state.query;
  const choices = [];
  const nextTime = { '': '7d', today: '7d', '24h': '7d', '7d': '30d' }[q?.time.enabled ? q.time.preset : ''];
  if (nextTime) choices.push([`Look back ${nextTime === '7d' ? '7 days' : '30 days'}`, () => document.querySelector(`input[name="time-pick"][value="${nextTime}"]`).click()]);
  if (q?.magnitude.enabled && Number(q.magnitude.min) > 0) choices.push(['Show all sizes', () => document.querySelector('input[name="mag-pick"][value=""]').click()]);
  choices.push(['Clear all filters', () => $('reset-view').click()]);
  box.append(el('strong', null, 'Quiet here'), el('p', 'muted', `No earthquakes match ${describeWindow().toLowerCase()}. That is often good news.`));
  const row = el('div', 'quiet-actions');
  for (const [label, run] of choices) {
    const b = el('button', null, label);
    b.type = 'button';
    b.addEventListener('click', run);
    row.append(b);
  }
  box.append(row);
  return box;
}

/** The dot beside the status: green and pulsing while the list refreshes itself. */
function setLive(failed = false) {
  const dot = $('live');
  dot.dataset.state = failed ? 'error' : $('auto').checked ? 'on' : 'off';
  dot.title = failed ? 'Could not refresh' : $('auto').checked ? 'Live: updates every minute' : 'Auto-refresh is off';
}

function renderList(quakes) {
  const bySize = $('sort').value === 'mag';
  const sorted = [...quakes].sort((a, b) => (bySize ? (b.mag ?? -99) - (a.mag ?? -99) : b.time - a.time));
  const rows = sorted.slice(0, LIST_LIMIT);
  const selectedIndex = sorted.findIndex((q) => q.id === state.selected);
  if (selectedIndex >= LIST_LIMIT) rows.push(sorted[selectedIndex]);

  const items = rows.map((q) => {
    const button = el('button', 'quake');
    button.type = 'button';
    button.dataset.id = q.id;
    button.title = fullTime(q.time);
    button.setAttribute('aria-pressed', String(q.id === state.selected));
    const details = [shortTime(q.time), q.depth === null ? null : `${q.depth.toFixed(0)} km deep`, q.source === 'EMSC' ? 'via EMSC' : null];
    if (q.distanceKm !== undefined) {
      const d = state.unit === 'mi' ? q.distanceKm / KM_PER_MILE : q.distanceKm;
      details.push(`${d.toFixed(0)} ${state.unit} away`);
    }
    const text = el('span', 'text');
    text.append(el('span', 'place', q.place), el('span', 'muted', details.filter(Boolean).join(' · ')));
    const dot = el('span', `dot depth-${depthClass(q.depth)}`);
    if (q.id === state.latestId) text.firstChild.append(el('span', 'latest-tag', 'Latest'));
    const mag = el('span', 'mag', magText(q.mag));
    mag.dataset.band = String(magBand(q.mag));
    if (state.fresh?.has(q.id)) button.classList.add('fresh');
    button.append(mag, text, dot);
    const item = el('li');
    item.append(button);
    return item;
  });
  if (sorted.length > LIST_LIMIT) {
    items.push(el('li', 'note', `${(sorted.length - LIST_LIMIT).toLocaleString()} more not listed. Narrow the search to see them.`));
  }
  if (!sorted.length) items.push(emptyState());
  $('list').replaceChildren(...items);
  $('list').removeAttribute('aria-busy');
}

function render() {
  if (!state.windows) return;
  const quakes = visibleQuakes();
  const largest = quakes.reduce((m, q) => (q.mag !== null && (m === null || q.mag > m) ? q.mag : m), null);
  $('count').textContent = `${quakes.length.toLocaleString()} earthquake${quakes.length === 1 ? '' : 's'}`;
  $('summary').textContent = `${describeWindow()}${largest === null ? '' : ` · largest M ${largest.toFixed(1)}`}`;
  state.latest = quakes.reduce((best, q) => (!best || q.time > best.time ? q : best), null);
  state.latestId = state.latest?.id ?? null;
  renderHero(quakes);
  renderList(quakes);
  markLatest();
  if (state.view === 'map') {
    const w = state.windows.map;
    player.load(quakes, { start: w.start, end: w.end ?? state.loadedAt });
    map.setQuakes(quakes);
    map.select(state.selected);
    section.setQuakes(quakes);
  } else {
    const w = state.windows.chart;
    chart.select(state.selected);
    chart.setData(quakes, { start: w.start, end: w.end ?? state.loadedAt });
  }
}

/** The halo and the "Latest" chip mark the newest quake until a person selects it. */
function markLatest() {
  const show = state.latestId !== null && state.latestId !== state.selected;
  map.setLatest(show ? state.latest : null);
  chart.setLatest(show ? state.latestId : null);
  for (const tag of $('list').querySelectorAll('.latest-tag')) tag.hidden = !show;
}

function select(id, source) {
  // Picking from the list returns to the normal map so the event can be shown.
  if (source === 'list') {
    player.stop();
    // On a phone the list covers the map: show the map first, so the card is placed within it.
    closePanel('show-list');
    map.resize();
  }
  state.selected = id;
  markLatest();
  for (const button of $('list').querySelectorAll('.quake')) {
    const on = button.dataset.id === id;
    button.setAttribute('aria-pressed', String(on));
    if (on && source !== 'list') {
      // Scroll only the list: scrollIntoView could also move the whole page on a phone.
      const list = $('list').getBoundingClientRect();
      const row = button.getBoundingClientRect();
      if (row.top < list.top) $('list').scrollTop -= list.top - row.top;
      else if (row.bottom > list.bottom) $('list').scrollTop += row.bottom - list.bottom;
    }
  }
  if (state.view === 'map') map.select(id, { focus: source === 'list' });
  else chart.select(id);
}

/** Map, Timeline and (on a phone) List are views: exactly one is selected. */
function syncTabs() {
  const listOpen = document.body.classList.contains('show-list');
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const on = tab.id === 'show-list' ? listOpen : tab.dataset.view === state.view && !listOpen;
    tab.setAttribute('aria-selected', String(on));
  }
  // The map's own controls have nothing to do with the list.
  document.querySelector('.layer-controls').hidden = listOpen;
}

function setView(view) {
  state.view = view;
  if (state.query) writeLink(state.query);
  syncTabs();
  $('map').hidden = view !== 'map';
  $('chart').hidden = view !== 'chart';
  $('faults-control').hidden = view !== 'map';
  $('playbar').hidden = view !== 'map';
  $('depth-view').hidden = view !== 'map';
  player.stop();
  section.setVisible(view === 'map');
  if (view === 'map') {
    map.resize();
    if (state.needsFrame) {
      map.frame(state.area);
      state.needsFrame = false;
    }
  }
  render();
}

/** Keeps the address bar matching the search, so copying it (or reloading) gives the same view. */
function writeLink(filters) {
  if (!onWebsite) return;
  const q = new URLSearchParams(encodeView(filters, state.view));
  if (state.shared) q.set('quake', state.shared.id);
  history.replaceState(null, '', location.pathname + (q.size ? `?${q}` : ''));
}

/** Puts the settings from a shared link into the filters. */
function applyLink(link) {
  const { place } = link;
  if (place?.mode === 'place') {
    setPlace(place.country);
    setPlaceMode('place');
    $('postal').value = place.code;
    $('radius').value = String(place.radius);
    $('unit').value = $('fault-unit').value = place.unit;
    $('major').value = '';
  } else if (place?.mode === 'fault') {
    setPlace('us');
    $('postal').value = '';
    setPlaceMode('fault');
    $('major').value = place.id;
    $('fault-distance').value = String(place.distance);
    $('unit').value = $('fault-unit').value = place.unit;
    if (!$('faults').checked) $('faults').click();
  }
  if (link.magMin !== null) $('mag-min').value = String(link.magMin);
  if (link.magMax !== null) $('mag-max').value = String(link.magMax);
  if (link.preset) {
    $('preset').value = link.preset;
    if (link.preset === 'custom') {
      const set = (prefix, when) => {
        $(`${prefix}-date`).value = when.slice(0, 10);
        $(`${prefix}-hour`).value = String(Number(when.slice(11, 13)));
      };
      set('start', link.from);
      startPicked = true;
      $('end-now').checked = link.to === 'now';
      if (link.to !== 'now') set('end', link.to);
    }
  }
  syncControls();
  syncHome();
}

/** The address that opens this same search, from the last search that ran. */
function viewLink() {
  const query = encodeView(state.query ?? readFilters(), state.view);
  return new URL(location.pathname, location.origin).href + (query ? `?${query}` : '');
}

async function shareView() {
  const button = $('share-view');
  const label = button.textContent;
  const url = viewLink();
  if (navigator.share) {
    try {
      return await navigator.share({ title: 'Quake Deck', text: 'Earthquakes on Quake Deck', url });
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = 'Link copied';
  } catch {
    setStatus(url);
  }
  setTimeout(() => { button.textContent = label; }, 2000);
}

function syncControls() {
  $('custom').hidden = $('preset').value !== 'custom';
  syncChips();
  for (const id of ['end-date', 'end-hour']) $(id).disabled = $('end-now').checked;
  showCurrentFinish();
}

function setDateHour(prefix, ms) {
  $(`${prefix}-date`).value = localDate(ms);
  $(`${prefix}-hour`).value = String(new Date(ms).getHours());
}

/** While "Now" is checked, the greyed finish fields follow the clock. */
function showCurrentFinish() {
  if ($('end-now').checked) setDateHour('end', Date.now());
}

const hourName = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
for (const id of ['start-hour', 'end-hour']) {
  $(id).append(...Array.from({ length: 24 }, (_, h) => new Option(hourName.format(new Date(2000, 0, 1, h)), String(h))));
}
// Until the user picks a start, it stays 24 hours back from when "Choose hours" is selected.
let startPicked = false;
setDateHour('start', Date.now() - 864e5);
setInterval(showCurrentFinish, 60e3);

$('filters').addEventListener('submit', (e) => {
  e.preventDefault();
  search();
});
$('filters').addEventListener('change', (e) => {
  const { id, name, value } = e.target;
  // The quick choices fill in the fields below them, and apply right away.
  if (name === 'place-mode') return choosePlaceMode(value);
  if (name === 'mag-pick') {
    magCustom = value === 'custom';
    if (!magCustom) [$('mag-min').value, $('mag-max').value] = [value, ''];
    syncChips();
    if (magCustom) $('mag-min').focus();
    else search();
    return;
  }
  if (name === 'time-pick') {
    $('preset').value = value;
    $('preset').dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (id === 'mag-min' || id === 'mag-max') magCustom = true;
  if (id === 'fault-unit') $('unit').value = value;
  if (id === 'start-date' || id === 'start-hour') startPicked = true;
  if (id === 'preset' && e.target.value === 'custom' && !startPicked) setDateHour('start', Date.now() - 864e5);
  syncControls();
  // A postal code and a major fault are two ways to choose the place, so one replaces the other.
  if (id === 'country' && $('postal').hidden && e.target.value !== HERE) {
    $('postal').value = '';
    setPlace(e.target.value);
    syncHome();
  }
  if (id === 'major' && e.target.value) {
    setPlaceMode('fault');
    if ($('country').value === HERE) setPlace('us');
    $('postal').value = '';
    // Show the fault lines, so any part of the fault can be opened underground.
    if (!$('faults').checked) $('faults').click();
  }
  if (id === 'postal' && e.target.value.trim()) {
    setPlaceMode('place');
    $('major').value = '';
  }
  $('fault-unit').value = $('unit').value;
  syncHome();
  if (id === 'unit' || id === 'fault-unit') section.refreshWording();
  if (id === 'auto') setLive();
  // Picking a time range or fault applies right away. Typed values apply on Search or Enter.
  if (id === 'preset' || id === 'major') search();
});
$('pills').addEventListener('click', () => $('show-filters').click());
$('pills').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('show-filters').click(); } });
for (const id of ['refresh', 'refresh-top']) $(id).addEventListener('click', () => search({ background: true }));
$('postal').addEventListener('input', syncHome);
$('radius').addEventListener('input', syncHome);
$('home-set').addEventListener('click', saveHome);
// Browsers only share location with secure web pages; the desktop app has no location service.
$('here').hidden = !(location.protocol.startsWith('http') && window.isSecureContext && navigator.geolocation);
$('here').addEventListener('click', useMyLocation);
$('home-clear').addEventListener('click', forgetHome);
$('home-go').addEventListener('click', () => {
  applyHome();
  closePanel('show-filters');
  search();
});
$('faults').addEventListener('change', async (e) => {
  try {
    await map.showFaults(e.target.checked);
  } catch (err) {
    e.target.checked = false;
    setStatus(err.message, true);
    return;
  }
  // The plates that dive underground come with the fault lines; they load on first use and are optional.
  try {
    map.showSlabs(await loadSlabs(), e.target.checked);
  } catch {
    // Without the plate data the fault lines still work.
  }
});
$('sort').addEventListener('change', () => renderList(visibleQuakes()));
$('list').addEventListener('click', (e) => {
  const button = e.target.closest('.quake');
  if (button) select(button.dataset.id, 'list');
});
for (const tab of document.querySelectorAll('[role="tab"][data-view]')) {
  tab.addEventListener('click', () => {
    closePanel('show-list');
    setView(tab.dataset.view);
  });
}
// On a phone the list is a third view, shown below the tabs.
$('show-list').addEventListener('click', () => {
  document.body.classList.add('show-list');
  syncTabs();
  document.documentElement.style.setProperty('--viewbar-h', `${document.querySelector('.viewbar').offsetHeight}px`);
  map.resize();
  frameWhenShown();
});
setInterval(() => {
  // Auto-refresh waits while a replay is open, so it is not interrupted.
  if ($('auto').checked && !player.active && !document.body.classList.contains('loading')) search({ background: true });
}, REFRESH_MS);

const syncDarkToggle = () => ($('dark').checked = isDark());
onThemeChange(syncDarkToggle);
$('dark').addEventListener('change', (e) => setTheme(e.target.checked ? 'dark' : 'light'));
syncDarkToggle();

// Phones show one thing at a time: these buttons open the filters, the list and fault details.
for (const [button, name] of [['show-filters', 'show-filters'], ['show-details', 'show-details']]) {
  $(button).addEventListener('click', () => {
    const on = document.body.classList.toggle(name);
    $(button).setAttribute('aria-pressed', String(on));
    map.resize();
    frameWhenShown();
  });
}
function closePanel(name) {
  document.body.classList.remove(name);
  if (name !== 'show-list') $(name).setAttribute('aria-pressed', 'false');
  syncTabs();
  frameWhenShown();
}
$('filters').addEventListener('submit', () => closePanel('show-filters'));
$('filters-hide').addEventListener('click', () => closePanel('show-filters'));

/** Pulling the list down from its top searches again, like pull-to-refresh. */
{
  const list = $('list');
  const pull = $('pull');
  const NEEDED = 70;
  let from = null;
  const settle = (height = 0) => {
    pull.classList.add('settling');
    pull.style.height = `${height}px`;
  };
  list.addEventListener('touchstart', (event) => {
    from = event.touches.length === 1 && list.scrollTop === 0 ? event.touches[0].clientY : null;
    pull.classList.remove('settling');
  }, { passive: true });
  list.addEventListener('touchmove', (event) => {
    if (from === null) return;
    const down = event.touches[0].clientY - from;
    if (down <= 0 || list.scrollTop > 0) return settle();
    pull.style.height = `${Math.min(56, down * 0.5)}px`;
    pull.textContent = down >= NEEDED ? 'Release to refresh' : 'Pull down to refresh';
  }, { passive: true });
  const release = (event) => {
    if (from === null) return;
    const down = (event.changedTouches?.[0]?.clientY ?? from) - from;
    from = null;
    if (down >= NEEDED && !document.body.classList.contains('loading')) {
      pull.textContent = 'Refreshing…';
      settle(32);
      search({ background: true }).finally(() => settle());
    } else settle();
  };
  list.addEventListener('touchend', release, { passive: true });
  list.addEventListener('touchcancel', release, { passive: true });
}

/** Whether a swipe that began on el would scroll something inside the panel instead of closing it. */
function scrollsDown(el, panel) {
  for (let node = el; node && node !== panel.parentElement; node = node.parentElement) {
    const scrolls = /auto|scroll/.test(getComputedStyle(node).overflowY);
    if (scrolls && node.scrollHeight > node.clientHeight + 1 && node.scrollTop + node.clientHeight < node.scrollHeight - 2) return true;
  }
  return false;
}

/** On a phone, swiping up closes a panel that covers the map (unless the swipe is scrolling it). */
function swipeUpToClose(panel, name) {
  let start = null;
  /** Closes the panel once a finger has clearly moved up. */
  const check = (t) => {
    if (!start || !document.body.classList.contains(name)) return;
    const up = start.y - t.clientY;
    if (up < 50 || Math.abs(t.clientX - start.x) > up * 0.8) return;
    // The header, the button bar and the handle never scroll, so a swipe up there always closes.
    const from = start.target;
    start = null;
    if (!from.closest('[data-swipe-close]') && scrollsDown(from, panel)) return;
    closePanel(name);
  };
  panel.addEventListener('touchstart', (event) => {
    const t = event.touches[0];
    start = event.touches.length === 1 && !event.target.closest('input[type="range"]') ? { x: t.clientX, y: t.clientY, target: event.target } : null;
  }, { passive: true });
  panel.addEventListener('touchmove', (event) => check(event.touches[0]), { passive: true });
  panel.addEventListener('touchend', (event) => check(event.changedTouches[0]), { passive: true });
  panel.addEventListener('touchcancel', () => (start = null), { passive: true });
}
swipeUpToClose($('filters'), 'show-filters');

/** Frames a search that finished while the map was covered. */
function frameWhenShown() {
  if (!state.needsFrame || state.view !== 'map' || !$('map').clientWidth) return;
  map.resize();
  map.frame(state.area);
  state.needsFrame = false;
}

createResizer({
  handle: $('section-resize'), panel: $('section'), above: document.querySelector('.stage'), column: document.querySelector('.viewer'),
});

function setListCollapsed(collapsed) {
  document.querySelector('aside').classList.toggle('collapsed', collapsed);
  const button = $('list-toggle');
  button.textContent = collapsed ? '»' : '«';
  button.title = collapsed ? 'Show the earthquake list' : 'Hide the list';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', String(!collapsed));
}
$('list-toggle').addEventListener('click', () => {
  const collapsed = !document.querySelector('aside').classList.contains('collapsed');
  setListCollapsed(collapsed);
  try {
    localStorage.setItem('listCollapsed', String(collapsed));
  } catch {
    // The choice is then only kept until the app closes.
  }
});
try {
  setListCollapsed(localStorage.getItem('listCollapsed') === 'true');
} catch {
  setListCollapsed(false);
}

/** Back to today's earthquakes worldwide, as the app first opens without a home. */
function reset() {
  // The saved home, distance unit, auto-refresh and dark mode are preferences, so they stay.
  const unit = $('unit').value;
  const auto = $('auto').checked;
  $('filters').reset();
  $('auto').checked = auto;
  $('dark').checked = isDark();
  $('unit').value = $('fault-unit').value = unit;
  setPlace('us');
  setPlaceMode('everywhere');
  magCustom = false;
  startPicked = false;
  setDateHour('start', Date.now() - 864e5);
  syncControls();
  syncHome();
  $('sort').value = 'time';
  if ($('faults').checked) $('faults').click();
  player.stop();
  section.close();
  chart.closeCard();
  state.selected = state.shared = null;
  // Otherwise reloading the page would open a shared quake again.
  if (location.search) history.replaceState(null, '', location.pathname);
  for (const name of ['show-filters', 'show-list', 'show-details']) closePanel(name);
  $('list').scrollTop = 0;
  if (state.view !== 'map') setView('map');
  map.resize();
  map.frame(null);
  search();
}
$('reset-view').addEventListener('click', reset);

/** Used by the automated checks. */
export const testHooks = {
  /** What the 2D and 3D pictures each use for the same earthquakes. */
  sectionDebug: () => section.debug(),
  /** Where a map position is on screen right now. */
  screenPoint(latLng) {
    const box = $('map').getBoundingClientRect();
    const point = map.leaflet.latLngToContainerPoint(latLng);
    return { x: box.x + point.x, y: box.y + point.y };
  },
  /** The map's centre and zoom. */
  mapView: () => ({ center: map.leaflet.getCenter(), zoom: map.leaflet.getZoom() }),
  center(latLng) {
    map.leaflet.setView(latLng, 11, { animate: false });
  },
  /** Centers the map on the middle of a named fault. */
  async focusFault(name) {
    const feature = (await map.faultData()).features.find((f) => f.properties.name === name);
    const coords = feature.geometry.coordinates;
    const i = Math.floor(coords.length / 2);
    const [a, b] = [coords[i - 1], coords[i]];
    map.leaflet.setView([(a[1] + b[1]) / 2, (a[0] + b[0]) / 2], 13, { animate: false });
  },
};

for (const group of MAJOR_FAULTS) {
  const options = document.createElement('optgroup');
  options.label = group.region;
  options.append(...group.faults.map((f) => new Option(f.name, f.id)));
  $('major').append(options);
}

syncControls();
// A link's own place wins over the saved home; its other filters apply on top of home.
const link = onWebsite
  ? decodeView(location.search, {
    countries: new Set([...$('country').options].map((o) => o.value).filter((v) => v !== HERE)),
    faults: new Set(MAJOR_FAULTS.flatMap((g) => g.faults.map((f) => f.id))),
  })
  : null;
if (home && !link?.place) applyHome();
else syncHome();
if (link) applyLink(link);
$('share-view').hidden = !onWebsite;
$('share-view').addEventListener('click', shareView);
setupInstall({ buttons: document.querySelectorAll('.install'), say: (text) => setStatus(text) });
search().then(async () => {
  if (link?.view === 'chart') setView('chart');
  await openShared();
});
