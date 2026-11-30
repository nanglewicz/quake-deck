// The banner that shows the area summary across the top. It collapses to a headline; on a phone
// it starts that way and opens as a sheet over the lower part of the screen.
import { el, fullTime, shortTime, anySignal } from './format.mjs';
import { loadActivity, activityText } from './activity.mjs';
import { distanceText } from './plain.mjs';

export function createActivityCard({ card, onShow, onResize }) {
  const phone = window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
  const KEY = 'quakeDeck.summaryCollapsed';
  let request = null;
  let shownFor = null; // the place on screen, so a refresh keeps the banner open or closed

  /** Closed on a phone; on a computer, open unless it was last collapsed. */
  function startsOpen() {
    if (phone.matches) return false;
    try {
      return localStorage.getItem(KEY) !== 'true';
    } catch {
      return true;
    }
  }

  function setOpen(open) {
    card.classList.toggle('open', open);
    const button = card.querySelector('.activity-toggle');
    if (button) {
      button.textContent = !open ? '▾' : phone.matches ? '✕' : '▴';
      button.title = open ? 'Collapse' : 'Expand';
      button.setAttribute('aria-expanded', String(open));
      button.setAttribute('aria-label', button.title);
    }
    onResize();
  }

  /** A choice made by the user, which a computer remembers. */
  function choose(open) {
    setOpen(open);
    if (phone.matches) return;
    try {
      localStorage.setItem(KEY, String(!open));
    } catch {
      // The choice then lasts only for this visit.
    }
  }

  phone.addEventListener('change', () => setOpen(startsOpen()));
  // Tapping the collapsed headline opens it too.
  card.addEventListener('click', (event) => {
    if (!card.classList.contains('open') && !event.target.closest('button, a')) choose(true);
  });
  // The phone sheet closes when the user turns to something else.
  document.addEventListener('pointerdown', (event) => {
    if (phone.matches && card.classList.contains('open') && !card.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && phone.matches && card.classList.contains('open')) setOpen(false);
  });

  function clear() {
    request?.abort();
    shownFor = null;
    card.hidden = true;
    card.replaceChildren();
    onResize();
  }

  function draw(area, unit, { summary, forecast, radiusKm }) {
    // "Manhattan Beach, CA" reads better as just the town in a headline.
    const place = area.label.split(',')[0];
    const { title, detail, compared, quake, role, action } = activityText(summary, place === 'your location' ? 'you' : place, distanceText(radiusKm, unit));
    const parts = [];
    if (quake && quake.mag !== null) {
      const badge = el('div', 'activity-badge');
      badge.title = `${role}: magnitude ${quake.mag.toFixed(1)}`;
      badge.append(el('strong', null, quake.mag.toFixed(1)), el('span', null, role));
      parts.push(badge);
    }
    const text = el('div', 'activity-text');
    text.append(el('h2', null, title), el('p', null, detail));
    if (compared) text.append(el('span', 'activity-tag', compared));
    const toggle = el('button', 'activity-toggle');
    toggle.type = 'button';
    toggle.addEventListener('click', () => choose(!card.classList.contains('open')));
    parts.push(text, toggle);
    if (forecast) {
      const box = el('div', 'forecast');
      box.append(el('strong', null, `Chance of more quakes through ${shortTime(forecast.until)}`));
      const list = el('ul');
      for (const { magnitude, chance } of forecast.chances) {
        const item = el('li');
        item.append(el('strong', null, chance.replace('less than ', '<').replace('more than ', '>')), el('span', null, `magnitude ${magnitude}+`));
        list.append(item);
      }
      box.append(list);
      parts.push(box, el('p', 'activity-note', `USGS forecast for the area of the main quake, issued ${fullTime(forecast.issued)}. It is not a prediction, and a larger quake is always possible.`));
    }
    if (quake) {
      const actions = el('div', 'activity-actions');
      const button = el('button', 'primary', action);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (phone.matches) setOpen(false);
        onShow(quake);
      });
      const link = el('a', null, 'USGS details');
      link.href = quake.url;
      link.target = '_blank';
      link.rel = 'noopener';
      actions.append(button, link);
      parts.push(actions);
    }
    const open = card.classList.contains('open');
    card.replaceChildren(...parts);
    card.hidden = false;
    setOpen(open);
  }

  return {
    clear,
    /** area is a searched place with lat and lon; anything else hides the banner. */
    async show(area, unit) {
      if (!area || area.features) return clear();
      const key = `${area.lat},${area.lon},${area.radiusKm}`;
      // Never leave another place's summary up while this one loads.
      if (key !== shownFor) clear();
      request?.abort();
      const controller = (request = new AbortController());
      try {
        const data = await loadActivity(area, anySignal(controller.signal, 45e3));
        if (controller !== request) return;
        if (key !== shownFor) card.classList.toggle('open', startsOpen());
        shownFor = key;
        draw(area, unit, data);
      } catch {
        // The list and map still work; an old summary would mislead, so show none.
        if (controller === request) clear();
      }
    },
  };
}
