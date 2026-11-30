// Canvas scatter chart: local time on x, magnitude on y.
import { depthClass, linearTicks, timeTicks } from './core.mjs';
import { el, magText, depthText, fullTime, cssVar, depthColors, timeZone } from './format.mjs';
import { onThemeChange } from './theme.mjs';

const MARGIN = { top: 16, right: 20, bottom: 52, left: 52 };
const HIT_RADIUS = 14;
const HOUR_SPACING = 18; // px
const SLANT_EXTRA = 16; // px of extra bottom margin for slanted labels

export function createChart(container, { onSelect }) {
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
  let range = { start: Date.now() - 864e5, end: Date.now() };
  let points = []; // screen positions, ordered by time
  let selected = null;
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
    const x = (t) => plot.x + ((t - range.start) / (range.end - range.start)) * plot.w;
    const y = (m) => plot.y + plot.h - ((m - lo) / (hi - lo)) * plot.h;

    ctx.font = '12px system-ui, "Segoe UI", sans-serif';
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
    points = quakes.map((q) => ({ q, x: x(q.time), y: y(q.mag) }));
    const radius = quakes.length > 2000 ? 3 : 4.5;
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
    for (const p of points) {
      if (p.q.id === selected || p.q.id === hovered) dot(p, radius + 2.5, cssVar('--ink'), 2);
    }

    empty.hidden = quakes.length > 0;
    canvas.setAttribute('aria-label', `Scatter chart of ${quakes.length} earthquakes, magnitude over local time. The list beside it shows the same events.`);
  }

  function showTooltip(p) {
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

  function nearest(event) {
    const box = canvas.getBoundingClientRect();
    const mx = event.clientX - box.left;
    const my = event.clientY - box.top;
    let best = null;
    let bestDistance = HIT_RADIUS ** 2;
    for (const p of points) {
      const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
      if (d <= bestDistance) [best, bestDistance] = [p, d];
    }
    return best;
  }

  canvas.addEventListener('pointermove', (e) => hover(nearest(e)));
  canvas.addEventListener('pointerleave', () => hover(null));
  canvas.addEventListener('click', (e) => {
    const p = nearest(e);
    if (p) onSelect(p.q.id, 'chart');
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
    }
  });
  canvas.addEventListener('blur', () => hover(null));

  new ResizeObserver(draw).observe(container);
  onThemeChange(draw);

  return {
    setData(all, window_) {
      quakes = all.filter((q) => q.mag !== null).sort((a, b) => a.time - b.time);
      range = window_;
      hovered = null;
      tooltip.hidden = true;
      draw();
    },
    select(id) {
      selected = id;
      draw();
    },
  };
}
