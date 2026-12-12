// Turns a search into a web address, and an address back into a search, so a view can be shared.
// Only the filters travel in a link. A saved home and "My location" never do.

const PRESETS = new Set(['24h', '7d', '30d', 'custom']);
const UNITS = new Set(['mi', 'km']);
const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:00$/;
const ZIP = /^[a-z0-9][a-z0-9 -]{0,11}$/i;
const num = (text, { min = -Infinity, max = Infinity } = {}) => {
  if (text === null || text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/** The query string for the searched filters (as readFilters returns them) and the open view. */
export function encodeView(filters, view = 'map') {
  const p = new URLSearchParams();
  const { fault, postal, magnitude, time } = filters;
  if (fault.id) {
    p.set('fault', fault.id);
    p.set('d', String(fault.distance));
    p.set('u', fault.unit);
  } else if (postal.enabled && postal.country !== 'here') {
    p.set('c', postal.country);
    p.set('zip', postal.code.trim());
    p.set('r', String(postal.radius));
    p.set('u', postal.unit);
  }
  if (magnitude.enabled) {
    if (magnitude.min !== '') p.set('min', String(magnitude.min));
    if (magnitude.max !== '') p.set('max', String(magnitude.max));
  }
  if (time.enabled && time.preset !== 'today') {
    p.set('when', time.preset);
    if (time.preset === 'custom') {
      p.set('from', time.start);
      p.set('to', time.endNow ? 'now' : time.end);
    }
  }
  if (view === 'chart') p.set('view', 'timeline');
  return p.toString();
}

/**
 * The settings in a query string, or null when it holds none. Anything unrecognised is dropped, so a
 * hand-edited link cannot put an odd value into a field. known lists the countries and fault ids on offer.
 */
export function decodeView(search, known) {
  const p = new URLSearchParams(search);
  const out = { place: null, magMin: null, magMax: null, preset: null, from: null, to: null, view: 'map' };
  const faultId = p.get('fault');
  if (faultId && known.faults.has(faultId)) {
    out.place = { mode: 'fault', id: faultId, distance: num(p.get('d'), { min: 0.1, max: 20000 }) ?? 30, unit: UNITS.has(p.get('u')) ? p.get('u') : 'mi' };
  } else if (p.get('zip') && ZIP.test(p.get('zip')) && known.countries.has(p.get('c') ?? 'us')) {
    out.place = {
      mode: 'place', country: p.get('c') ?? 'us', code: p.get('zip'),
      radius: num(p.get('r'), { min: 0.1, max: 20000 }) ?? 250, unit: UNITS.has(p.get('u')) ? p.get('u') : 'mi',
    };
  }
  out.magMin = num(p.get('min'), { min: -2, max: 10 });
  out.magMax = num(p.get('max'), { min: -2, max: 10 });
  const when = p.get('when');
  if (PRESETS.has(when)) out.preset = when;
  if (when === 'custom') {
    if (WHEN.test(p.get('from') ?? '')) out.from = p.get('from');
    const to = p.get('to');
    out.to = to === 'now' || WHEN.test(to ?? '') ? to : 'now';
    // A custom range with no start is not a range.
    if (!out.from) out.preset = null;
  }
  if (p.get('view') === 'timeline') out.view = 'chart';
  const any = out.place || out.magMin !== null || out.magMax !== null || out.preset || out.view === 'chart';
  return any ? out : null;
}
