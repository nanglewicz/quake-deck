// The banner that shows the area summary across the top. It collapses to a headline; on a phone
// it starts that way and opens as a sheet over the lower part of the screen.
import { el, fullTime, shortTime, anySignal } from './format.mjs';
import { loadActivity, activityText } from './activity.mjs';
import { distanceText } from './plain.mjs';

/** How far a sideways swipe must travel to remove the banner. */
const SWIPE_PIXELS = 80;

export function createActivityCard({ card, onShow, onResize, onDismiss }) {
  const phone = window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
  const KEY = 'quakeDeck.summaryCollapsed';
  let request = null;
  let shownFor = null; // the place on screen, so a refresh keeps the banner open or closed
  let showing = null; // what the banner says: the place and its main quake
  let dismissed = null; // what was swiped away, so a background refresh does not bring it back
  let swipe = null; // a finger moving across the banner
  let swiped = false; // so the tap that ends a swipe does not open the banner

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

  /** Takes the banner away until the next search, or until the place has a new main quake. */
  function remove() {
    dismissed = showing;
    card.hidden = true;
    card.style.transition = card.style.transform = card.style.opacity = '';
    onResize();
    onDismiss();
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
    if (!swiped && !card.classList.contains('open') && !event.target.closest('button, a')) choose(true);
  });

  // On a phone, swiping the closed banner left or right removes it.
  const settle = () => {
    card.style.transition = 'transform 0.18s, opacity 0.18s';
    card.style.transform = card.style.opacity = '';
  };
  card.addEventListener('pointerdown', (event) => {
    swiped = false;
    if (!phone.matches || !event.isPrimary || card.classList.contains('open')) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
  });
  card.addEventListener('pointermove', (event) => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    if (!swiped) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(event.clientY - swipe.y)) return;
      swiped = true;
      try {
        card.setPointerCapture(event.pointerId);
      } catch {
        // The swipe still works while the finger stays on the banner.
      }
    }
    swipe.dx = dx;
    card.style.transition = 'none';
    card.style.transform = `translateX(${dx}px)`;
    card.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / (card.offsetWidth || 1)));
  });
  const release = (event) => {
    if (swipe?.id !== event.pointerId) return;
    const { dx } = swipe;
    swipe = null;
    if (event.type === 'pointercancel' || Math.abs(dx) < SWIPE_PIXELS) return settle();
    const leaving = showing;
    card.style.transition = 'transform 0.18s, opacity 0.18s';
    card.style.transform = `translateX(${Math.sign(dx) * 110}%)`;
    card.style.opacity = '0';
    setTimeout(() => {
      // A new place may have arrived while it was sliding away.
      if (showing === leaving) remove();
    }, 190);
  };
  card.addEventListener('pointerup', release);
  card.addEventListener('pointercancel', release);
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
    // A computer has a button for what a phone does with a swipe.
    const close = el('button', 'activity-close', '✕');
    close.type = 'button';
    close.title = 'Remove this banner';
    close.setAttribute('aria-label', close.title);
    close.addEventListener('click', remove);
    parts.unshift(close);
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
    // A new main quake is news, even where the earlier banner was removed.
    showing = `${area.lat},${area.lon},${area.radiusKm},${summary.main?.id ?? ''}`;
    card.style.transition = card.style.transform = card.style.opacity = '';
    card.hidden = showing === dismissed;
    setOpen(open);
  }

  return {
    clear,
    /**
     * area is a searched place with lat and lon; anything else hides the banner.
     * asked is true for a search the user started, which brings back a removed banner.
     */
    async show(area, unit, asked = false) {
      if (asked) dismissed = null;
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
