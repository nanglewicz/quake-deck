// Radar-style replay: earthquakes appear on the map in time order, then fade.
import { advance, countUpTo, depthClass, fadeAlpha, labelAlpha, rateText, TRAIL_SHARE, LABEL_ABOVE } from './core.mjs';
import { el, magText, cssVar, depthColors } from './format.mjs';
import { onThemeChange } from './theme.mjs';


const clockFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function createPlayer({ map, playButton, stopButton, slider, speed, readout, onFrame }) {
  const canvas = el('canvas', 'replay');
  const clock = el('div', 'replay-clock');
  canvas.hidden = clock.hidden = true;
  map.container.append(canvas, clock);
  const ctx = canvas.getContext('2d');

  let quakes = []; // ordered by time
  let times = [];
  let range = null;
  let now = 0;
  let active = false;
  let frame = null;
  let last = null;

  /** Milliseconds of earthquake time per second of screen time. */
  const rate = () => (speed.value === 'real' ? 1000 : (range.end - range.start) / Number(speed.value));

  function draw() {
    if (!active) return;
    // The Underground view follows the same clock.
    onFrame({ now, trail: (range.end - range.start) * TRAIL_SHARE, start: range.start, end: range.end });
    const { width, height } = map.container.getBoundingClientRect();
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const colors = depthColors();
    const surface = cssVar('--surface');
    const ink = cssVar('--ink');
    const trail = (range.end - range.start) * TRAIL_SHARE;
    const shown = countUpTo(times, now);
    const labels = [];

    const circle = (p, r) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    };
    for (let i = 0; i < shown; i++) {
      const quake = quakes[i];
      const point = map.project(quake);
      if (point.x < -60 || point.y < -60 || point.x > width + 60 || point.y > height + 60) continue;
      const age = now - quake.time;
      const radius = map.radiusFor(quake.mag);
      ctx.globalAlpha = fadeAlpha(age, trail);
      circle(point, radius);
      ctx.fillStyle = colors[depthClass(quake.depth)];
      ctx.fill();
      ctx.strokeStyle = surface;
      ctx.lineWidth = 1;
      ctx.stroke();
      if (quake.mag > LABEL_ABOVE && age < trail) labels.push({ quake, point, radius, alpha: labelAlpha(age, trail) });
    }
    // Labels of larger events go on top of every dot and fade away with age.
    ctx.font = '600 13px "Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const { quake, point, radius, alpha } of labels) {
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 3;
      ctx.strokeStyle = surface;
      ctx.strokeText(`M ${magText(quake.mag)}`, point.x, point.y - radius - 4);
      ctx.fillStyle = ink;
      ctx.fillText(`M ${magText(quake.mag)}`, point.x, point.y - radius - 4);
    }
    ctx.globalAlpha = 1;
    // An open card stays on top: leave its area of the picture empty.
    const origin = map.container.getBoundingClientRect();
    for (const part of map.container.querySelectorAll('.leaflet-popup-content-wrapper, .leaflet-popup-tip')) {
      const box = part.getBoundingClientRect();
      ctx.clearRect(box.x - origin.x, box.y - origin.y, box.width, box.height);
    }

    clock.replaceChildren(
      el('strong', null, clockFormat.format(now)),
      el('div', 'muted', `${shown.toLocaleString()} of ${quakes.length.toLocaleString()} earthquakes`),
    );
  }

  function sync() {
    const playing = frame !== null;
    playButton.textContent = playing ? '❚❚ Pause' : '▶ Play';
    stopButton.disabled = !active;
    const position = active ? (now - range.start) / (range.end - range.start) : 0;
    slider.value = String(Math.round(position * Number(slider.max)));
    slider.setAttribute('aria-valuetext', active ? clockFormat.format(now) : 'Not playing');
    readout.textContent = range ? rateText(rate()) : '';
  }

  function tick(timestamp) {
    // Cap the step so a minimized window does not skip ahead.
    const seconds = last === null ? 0 : Math.min(0.25, (timestamp - last) / 1000);
    last = timestamp;
    now = advance(now, seconds, rate(), range.end);
    frame = now < range.end ? requestAnimationFrame(tick) : null;
    draw();
    sync();
    // Reaching the end is a pause too.
    if (frame === null) offerTaps();
  }

  function activate() {
    if (active) return true;
    if (!range) return false;
    active = true;
    now = range.start;
    canvas.hidden = clock.hidden = false;
    map.setReplay(true);
    return true;
  }

  function pause() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    sync();
  }

  /** Lets the quakes in the paused picture be tapped. */
  function offerTaps() {
    if (active) map.setPaused(new Set(quakes.slice(0, countUpTo(times, now)).map((q) => q.id)));
  }

  function play() {
    if (!activate()) return;
    if (now >= range.end) now = range.start;
    last = null;
    map.setPaused(null);
    frame = requestAnimationFrame(tick);
    sync();
  }

  /** Leaves replay and shows the normal map again. */
  function stop() {
    pause();
    if (active) {
      active = false;
      canvas.hidden = clock.hidden = true;
      map.setReplay(false);
      onFrame(null);
    }
    sync();
  }

  playButton.addEventListener('click', () => {
    if (frame === null) return play();
    pause();
    offerTaps();
  });
  stopButton.addEventListener('click', stop);
  slider.addEventListener('input', () => {
    // Read the position first: activating and pausing both redraw the slider.
    const position = Number(slider.value) / Number(slider.max);
    if (!activate()) return;
    pause();
    now = range.start + position * (range.end - range.start);
    draw();
    sync();
  });
  // Once the slider is let go.
  slider.addEventListener('change', offerTaps);
  speed.addEventListener('change', () => {
    draw();
    sync();
  });
  map.onMove(draw);
  map.onCard(draw);
  onThemeChange(draw);

  return {
    /** Supplies the events and time range to replay. Any replay in progress ends. */
    load(events, window_) {
      stop();
      quakes = [...events].sort((a, b) => a.time - b.time);
      times = quakes.map((q) => q.time);
      range = window_;
      playButton.disabled = slider.disabled = quakes.length === 0;
      sync();
    },
    stop,
    get active() {
      return active;
    },
  };
}
