// Canvas scatter chart: local time on x, magnitude on y.
import { depthClass, linearTicks, timeTicks } from './core.mjs';
import { el, magText, depthText, fullTime, cssVar, depthColors, timeZone } from './format.mjs';
import { onThemeChange } from './theme.mjs';

const MARGIN = { top: 16, right: 20, bottom: 52, left: 52 };
const HIT_RADIUS = 14;
const TOUCH_RADIUS = 24; // a fingertip is less exact than a pointer
const HOUR_SPACING = 18; // px
const SLANT_EXTRA = 16; // px of extra bottom margin for slanted labels
const MIN_SPAN = 10 * 60e3; // the closest zoom: ten minutes across
const DRAG_PX = 6; // movement before a press counts as a drag, not a tap

export function createChart(container, { onSelect, card }) {
  const canvas = el('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  const tooltip = el('div', 'tooltip');
  tooltip.hidden = true;
  const empty = el('div', 'empty', 'No earthquakes with a magnitude match these filters.');
  empty.hidden = true;
  container.append(canvas, tooltip, empty);
  const ctx = canvas.getContext('2d');

  let quakes = [];
  let full = { start: Date.now() - 864e5, end: Date.now() }; // everything that was searched
  let range = full; // the part in view; narrower than full when zoomed
  let plotBox = { x: MARGIN.left, w: 1 };
  const zoomed = () => range.start > full.start + 1 || range.end < full.end - 1;
  let points = []; // screen positions, ordered by time
  let selected = null;
  let latestId = null;
  let hovered = null;

  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const minuteFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const yearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

  function tickLabel(ms, unit) {
    const d = new Date(ms);
    if (unit === 'day') return range.end - range.start > 400 * 864e5 ? yearFmt.format(ms) : dayFmt.format(ms);
    if (d.getHours() === 0 && d.getMinutes() === 0) return dayFmt.format(ms);
    return (unit === 'hour' ? hourFmt : minuteFmt).format(ms);
  }

  function draw() {
    const { width, height } = container.getBoundingClientRect();
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const plotWidth = width - MARGIN.left - MARGIN.right;
    // Mark every hour whenever the marks stay at least HOUR_SPACING apart; slant the labels if they get tight.
    const hours = (range.end - range.start) / 3600e3;
    const everyHour = plotWidth / hours >= HOUR_SPACING;
    const maxTicks = Math.max(2, Math.floor(plotWidth / 90), everyHour ? Math.ceil(hours) + 1 : 0);
    const { ticks, unit } = timeTicks(range.start, range.end, maxTicks);
    const slant = ticks.length > 1 && plotWidth / ticks.length < 60;
    const bottom = MARGIN.bottom + (slant ? SLANT_EXTRA : 0);
    const plot = { x: MARGIN.left, y: MARGIN.top, w: plotWidth, h: height - MARGIN.top - bottom };
    const mags = quakes.map((q) => q.mag);
    // reduce, not Math.min(...), so 20,000 points are safe
    const lo = Math.floor(mags.reduce((a, b) => Math.min(a, b), 0));
    const hi = Math.max(lo + 1, Math.ceil(mags.reduce((a, b) => Math.max(a, b), 5) + 0.2));
    plotBox = { x: plot.x, w: plot.w };
    const x = (t) => plot.x + ((t - range.start) / (range.end - range.start)) * plot.w;
    const y = (m) => plot.y + plot.h - ((m - lo) / (hi - lo)) * plot.h;

    ctx.font = '12px "Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.lineWidth = 1;
    const line = (x1, y1, x2, y2, color) => {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    const grid = cssVar('--grid');
    const muted = cssVar('--muted');

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const m of linearTicks(lo, hi, Math.max(3, Math.floor(plot.h / 40)))) {
      const py = Math.round(y(m)) + 0.5;
      line(plot.x, py, plot.x + plot.w, py, grid);
      ctx.fillStyle = muted;
      ctx.fillText(String(m), plot.x - 8, py);
    }

    const baseline = plot.y + plot.h + 0.5;
    for (const t of ticks) {
      const px = Math.round(x(t)) + 0.5;
      line(px, plot.y, px, plot.y + plot.h, grid);
      line(px, baseline, px, baseline + 5, cssVar('--axis'));
      ctx.fillStyle = muted;
      ctx.save();
      ctx.translate(px, baseline + 8);
      if (slant) {
        ctx.rotate(-Math.PI / 4);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
      }
      ctx.fillText(tickLabel(t, unit), 0, 0);
      ctx.restore();
    }
    line(plot.x, baseline, plot.x + plot.w, baseline, cssVar('--axis'));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = muted;
    ctx.fillText(`Local time (${timeZone()})`, plot.x + plot.w / 2, height - 22);
    ctx.save();
    ctx.translate(14, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textBaseline = 'middle';
    ctx.fillText('Magnitude', 0, 0);
    ctx.restore();

    const colors = depthColors();
    const surface = cssVar('--surface');
    // Only what is in view is drawn, so zooming in on a busy week stays quick.
    const shown = quakes.filter((q) => q.time >= range.start - 36e5 && q.time <= range.end + 36e5);
    points = shown.map((q) => ({ q, x: x(q.time), y: y(q.mag) }));
    const radius = shown.length > 2000 ? 3 : 4.5;
    const dot = (p, r, ring, ringWidth) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = colors[depthClass(p.q.depth)];
      ctx.fill();
      ctx.strokeStyle = ring;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    };
    for (const p of points) dot(p, radius, surface, 1);
    const newest = points.find((p) => p.q.id === latestId);
    if (newest) {
      ctx.beginPath();
      ctx.arc(newest.x, newest.y, radius + 6, 0, Math.PI * 2);
      ctx.strokeStyle = cssVar('--accent');
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    for (const p of points) {
      if (p.q.id === selected || p.q.id === hovered) dot(p, radius + 2.5, cssVar('--ink'), 2);
    }

    empty.hidden = quakes.length > 0;
    syncZoomBar();
    canvas.setAttribute('aria-label', `Scatter chart of ${quakes.length} earthquakes, magnitude over local time. The list beside it shows the same events.`);
  }

  // Day, Week and All buttons, shown only when the search covers more than that.
  const bar = el('div', 'chart-zoom');
  const presets = [['Day', 864e5], ['Week', 7 * 864e5], ['All', Infinity]].map(([label, span]) => {
    const button = el('button', null, label);
    button.type = 'button';
    button.title = span === Infinity ? 'Show the whole search' : `Show the latest ${label.toLowerCase()}`;
    button.addEventListener('click', () => {
      setView(span === Infinity ? full : { start: full.end - span, end: full.end });
    });
    bar.append(button);
    return { button, span };
  });
  container.append(bar);
  function syncZoomBar() {
    const total = full.end - full.start;
    bar.hidden = total <= 864e5 * 1.05;
    for (const { button, span } of presets) {
      button.hidden = span !== Infinity && span >= total * 0.98;
      const current = span === Infinity ? !zoomed() : Math.abs(range.end - range.start - span) < 1e3;
      button.setAttribute('aria-pressed', String(current));
    }
  }

  function setViewQuiet(next) {
    const total = full.end - full.start;
    const span = Math.max(Math.min(MIN_SPAN, total), Math.min(next.end - next.start, total));
    const from = Math.max(full.start, Math.min(next.start, full.end - span));
    range = { start: from, end: from + span };
  }

  /** Shows a stretch of time, kept inside the search and no narrower than ten minutes. */
  function setView({ start, end }) {
    const total = full.end - full.start;
    const span = Math.max(Math.min(MIN_SPAN, total), Math.min(end - start, total));
    const from = Math.max(full.start, Math.min(start, full.end - span));
    range = { start: from, end: from + span };
    hover(null);
    unpin();
    draw();
  }
  const timeAt = (px) => range.start + ((px - plotBox.x) / plotBox.w) * (range.end - range.start);
  /** Zooms by a factor around a screen position, so the time under it stays put. */
  function zoomAround(factor, px) {
    const span = range.end - range.start;
    const next = span / factor;
    const t = timeAt(px);
    const keep = (t - range.start) / span;
    setView({ start: t - keep * next, end: t - keep * next + next });
  }
  const panBy = (dx) => {
    const shift = (-dx / plotBox.w) * (range.end - range.start);
    setView({ start: range.start + shift, end: range.end + shift });
  };

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const box = canvas.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 32 : 1;
    // Sideways scrolling, or Shift, slides along the time axis; otherwise the wheel and a trackpad pinch zoom.
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return panBy(-(e.deltaX || e.deltaY) * unit);
    zoomAround(Math.exp(-Math.max(-300, Math.min(300, e.deltaY * unit)) * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - box.left);
  }, { passive: false });
  canvas.addEventListener('dblclick', () => setView(full));

  function showTooltip(p) {
    // The open card already says it.
    if (pinned?.id === p.q.id) return (tooltip.hidden = true);
    tooltip.replaceChildren(
      el('strong', null, `M ${magText(p.q.mag)}`),
      el('div', null, p.q.place),
      el('div', 'muted', fullTime(p.q.time)),
      el('div', 'muted', depthText(p.q.depth)),
    );
    tooltip.hidden = false;
    const box = container.getBoundingClientRect();
    const left = p.x + 14 + tooltip.offsetWidth > box.width ? p.x - 14 - tooltip.offsetWidth : p.x + 14;
    tooltip.style.left = `${Math.max(0, left)}px`;
    tooltip.style.top = `${Math.min(Math.max(0, p.y - 20), box.height - tooltip.offsetHeight)}px`;
  }

  function hover(p) {
    const id = p?.q.id ?? null;
    if (id !== hovered) {
      hovered = id;
      draw();
    }
    if (p) showTooltip(p);
    else tooltip.hidden = true;
    canvas.style.cursor = p ? 'pointer' : 'default';
  }

  const phone = window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
  let pinned = null; // the open earthquake card, and which quake it is for

  function unpin() {
    pinned?.box.remove();
    pinned = null;
  }

  /** Opens the card for a quake where it can be read: on a phone, away from the finger. */
  function pin(p) {
    unpin();
    tooltip.hidden = true;
    const box = el('div', 'pinned-card chart-card');
    const close = el('button', 'close-card', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', unpin);
    box.append(card(p.q), close);
    container.append(box);
    pinned = { box, id: p.q.id };
    const area = container.getBoundingClientRect();
    if (phone.matches) {
      // The half of the screen opposite the tap: above or below upright, left or right sideways.
      const tall = window.innerHeight >= window.innerWidth;
      if (tall) box.classList.add(area.top + p.y > window.innerHeight / 2 ? 'at-top' : 'at-bottom');
      else box.classList.add(area.left + p.x > window.innerWidth / 2 ? 'at-left' : 'at-right');
      return;
    }
    const left = p.x + 16 + box.offsetWidth > area.width ? p.x - 16 - box.offsetWidth : p.x + 16;
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = `${Math.max(8, Math.min(p.y - box.offsetHeight / 2, area.height - box.offsetHeight - 8))}px`;
  }
  document.addEventListener('keydown', (e) => e.key === 'Escape' && unpin());

  function nearest(event) {
    const box = canvas.getBoundingClientRect();
    const mx = event.clientX - box.left;
    const my = event.clientY - box.top;
    let best = null;
    let bestDistance = (event.pointerType === 'touch' ? TOUCH_RADIUS : HIT_RADIUS) ** 2;
    for (const p of points) {
      const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
      if (d <= bestDistance) [best, bestDistance] = [p, d];
    }
    return best;
  }

  // Fingers have no hover: a tap opens the card, which stays until closed.
  let touched = false;
  const fingers = new Map(); // pointers currently down, for dragging and pinching
  let dragged = false;
  let travelled = 0;
  canvas.addEventListener('pointerdown', (e) => {
    touched = e.pointerType === 'touch';
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) [dragged, travelled] = [false, 0];
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Dragging still works while the pointer stays over the chart.
    }
  });
  const lift = (e) => fingers.delete(e.pointerId);
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('pointermove', (e) => {
    const held = fingers.get(e.pointerId);
    if (held) {
      const [dx, dy] = [e.clientX - held.x, e.clientY - held.y];
      const box = canvas.getBoundingClientRect();
      if (fingers.size === 2) {
        // Two fingers: spread to zoom in, pinch to zoom out, slide to move along the time axis.
        const other = [...fingers].find(([id]) => id !== e.pointerId)[1];
        const before = Math.abs(held.x - other.x);
        const after = Math.abs(e.clientX - other.x);
        Object.assign(held, { x: e.clientX, y: e.clientY });
        dragged = true;
        if (before > 8 && after > 8) zoomAround(after / before, (e.clientX + other.x) / 2 - box.left);
        panBy(dx / 2);
        return;
      }
      Object.assign(held, { x: e.clientX, y: e.clientY });
      travelled += Math.abs(dx) + Math.abs(dy);
      if (travelled > DRAG_PX) {
        dragged = true;
        tooltip.hidden = true;
        if (dx) panBy(dx);
      }
      return;
    }
    if (e.pointerType !== 'touch') hover(nearest(e));
  });
  canvas.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && hover(null));
  canvas.addEventListener('click', (e) => {
    // The end of a drag or pinch is not a tap on a quake.
    if (dragged) return (dragged = false);
    // Some browsers do not say on the click itself whether it was a finger.
    const p = nearest({ clientX: e.clientX, clientY: e.clientY, pointerType: touched ? 'touch' : 'mouse' });
    if (!p) return unpin();
    onSelect(p.q.id, 'chart');
    pin(p);
  });
  canvas.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!points.length) return;
    if (step) {
      e.preventDefault();
      const i = points.findIndex((p) => p.q.id === (hovered ?? selected));
      const next = i < 0 ? points.length - 1 : Math.min(points.length - 1, Math.max(0, i + step));
      hover(points[next]);
    } else if (e.key === 'Enter' && hovered) {
      onSelect(hovered, 'chart');
      const p = points.find((point) => point.q.id === hovered);
      if (p) pin(p);
    }
  });
  canvas.addEventListener('blur', () => hover(null));

  new ResizeObserver(draw).observe(container);
  onThemeChange(draw);

  return {
    setData(all, window_) {
      quakes = all.filter((q) => q.mag !== null).sort((a, b) => a.time - b.time);
      // A refresh that only moves the end keeps the zoom; a different search starts from the whole range.
      const keep = zoomed() && Math.abs(window_.start - full.start) < 1e3;
      const span = range.end - range.start;
      const pinnedToEnd = range.end >= full.end - 1;
      full = window_;
      range = full;
      if (keep) {
        const end = pinnedToEnd ? full.end : Math.min(range.end, full.end);
        range = full;
        setViewQuiet({ start: end - span, end });
      }
      hovered = null;
      tooltip.hidden = true;
      // A refresh leaves the card open while its quake is still shown.
      if (pinned && !quakes.some((q) => q.id === pinned.id)) unpin();
      draw();
    },
    /** Closes the open earthquake card, if any. */
    closeCard: () => unpin(),
    select(id) {
      selected = id;
      draw();
    },
    /** Rings the newest quake among those shown; takes effect on the next setData. */
    setLatest(id) {
      latestId = id;
    },
  };
}
