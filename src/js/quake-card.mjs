// The card shown for one earthquake on the map.
import { el, magText, fullTime } from './format.mjs';
import { slabNote } from './slab.mjs';
import { slabsIfLoaded } from './extra-data.mjs';
import { effectText, aftershockText, whereText, agoText, shareText } from './plain.mjs';

const onWebsite = location.protocol === 'https:' || location.protocol === 'http:';

/** On the website the link reopens Quake Deck on this quake. The desktop app has no web address, so it links to USGS. */
function shareLink(quake) {
  // An EMSC-only quake is not in USGS, so a shared link goes to EMSC.
  if (!onWebsite || quake.source === 'EMSC') return quake.url;
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('quake', quake.id);
  return url.href;
}

async function share(quake, button) {
  const text = shareText(quake, fullTime(quake.time));
  const url = shareLink(quake);
  if (onWebsite && navigator.share) {
    try {
      return await navigator.share({ title: 'Quake Deck', text, url });
    } catch (err) {
      // Closing the share sheet is not a failure; anything else falls back to copying.
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    button.textContent = 'Copied. Paste it into a message.';
  } catch {
    const box = el('input', 'share-link');
    box.readOnly = true;
    box.value = url;
    box.setAttribute('aria-label', 'Link to copy');
    button.replaceWith(box);
    box.select();
  }
}

/** from is the name of the place that quake.distanceKm is measured from. */
export function quakeCard(quake, { unit, from }) {
  const box = el('div', 'popup');
  const title = quake.mag === null ? 'Magnitude not yet measured' : `Magnitude ${magText(quake.mag)}`;
  box.append(
    el('strong', null, title),
    el('div', null, quake.place),
    el('div', 'muted', `${agoText(quake.time)} · ${fullTime(quake.time)}`),
    el('p', null, effectText(quake.mag, quake.depth, unit)),
  );
  const aftershocks = aftershockText(quake.mag, quake.depth);
  if (aftershocks) box.append(el('p', null, aftershocks));
  const where = whereText(quake, unit, from);
  if (where) box.append(el('p', null, where));
  const plate = slabNote(slabsIfLoaded(), quake);
  if (plate) box.append(el('p', null, plate));
  if (quake.source === 'EMSC') {
    box.append(el('p', 'muted', 'Reported by EMSC, the European-Mediterranean Seismological Centre. USGS has not listed it.'));
  }
  if (quake.tsunami) {
    const note = el('p', null, 'USGS marked this for tsunami information. Check ');
    const link = el('a', null, 'tsunami.gov');
    link.href = 'https://www.tsunami.gov/';
    link.target = '_blank';
    link.rel = 'noopener';
    note.append(link, '.');
    box.append(note);
  }
  const actions = el('div', 'popup-actions');
  const button = el('button', null, 'Share');
  button.type = 'button';
  button.addEventListener('click', () => share(quake, button));
  const link = el('a', null, quake.source === 'EMSC' ? 'EMSC details' : 'USGS details');
  link.href = quake.url;
  link.target = '_blank';
  link.rel = 'noopener';
  actions.append(button, link);
  box.append(actions);
  return box;
}
