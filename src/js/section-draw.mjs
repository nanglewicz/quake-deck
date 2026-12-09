// One continuous cut of the ground: terrain on top, depth below, sharing a sea-level line.
// Above sea level uses the elevation axis (right, metres); below it the depth axis (left, km).
// The picture can be zoomed and dragged like the map.
import { depthClass, fadeAlpha, labelAlpha, quakeRadius, LABEL_ABOVE } from './core.mjs';
import { sectionDip, offsetAtDepth, slipSense } from './section-core.mjs';
import { SYMBOLS, plainMovement } from './terms.mjs';
import { el, magText, depthText, shortTime, cssVar, depthColors } from './format.mjs';
import { distanceText } from './plain.mjs';
import { kmPer } from './simple.mjs';
import { plateShape } from './slab.mjs';
import { faultParts } from './quake-motion.mjs';
import { onThemeChange } from './theme.mjs';

const LEFT = 52;
const RIGHT = 56;
const TOP = 22;
const BOTTOM = 38;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 25;
const FONT = '12px "Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
/** Quakes this close to the modeled plane count as "on the fault". */
export const NEAR_KM = 3;
/** A fault whose bottom is not recorded is drawn this deep, fading out, rather than running off the picture. */

/** A round step giving about `count` ticks. */
function niceTicks(lo, hi, count) {
  if (!(hi > lo)) return [];
  const raw = (hi - lo) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw);
  const ticks = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}

export function createSectionCanvas(container, { onView, onPick }) {
  const canvas = el('canvas');
  canvas.setAttribute('role', 'img');
  canvas.tabIndex = 0;
  const tooltip = el('div', 'tooltip');
  tooltip.hidden = true;
  const zoomBar = el('div', 'zoom');
  const control = (label, name, action) => {
    const button = el('button', null, label);
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    button.addEventListener('click', action);
    zoomBar.append(button);
  };
  container.append(canvas, zoomBar, tooltip);
  const ctx = canvas.getContext('2d');

  let model = null;
  let replay = null; // { now, trail } while the replay runs
  let targets = []; // things that can be hovered
  let camera = { k: 1, x: 0, y: 0 }; // zoom and pan, applied on top of the home framing
  let highest = null; // top of the elevation axis, fixed until the view is reset
  let drag = null;
  let area = { left: LEFT, top: TOP, right: LEFT, bottom: TOP };

  function line(x1, y1, x2, y2, color, width = 1, dash = []) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** A line that fades away toward its far end. */
  function fadeLine(x1, y1, x2, y2, color, width) {
    const parts = 12;
    for (let i = 0; i < parts; i++) {
      ctx.globalAlpha = 1 - (i / parts) * 0.92;
      line(x1 + ((x2 - x1) * i) / parts, y1 + ((y2 - y1) * i) / parts, x1 + ((x2 - x1) * (i + 1)) / parts, y1 + ((y2 - y1) * (i + 1)) / parts, color, width);
    }
    ctx.globalAlpha = 1;
  }

  function polygon(points, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    points.forEach(([px, py], i) => ctx[i ? 'lineTo' : 'moveTo'](px, py));
    ctx.fill();
  }

  function text(value, x, y, { align = 'left', baseline = 'middle', color = cssVar('--ink'), halo = false, bold = false } = {}) {
    ctx.font = bold ? `600 ${FONT}` : FONT;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    if (halo) {
      ctx.strokeStyle = cssVar('--surface');
      ctx.lineWidth = 3;
      ctx.strokeText(value, x, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  function arrow(x, y, dx, dy, color) {
    const angle = Math.atan2(dy, dx);
    line(x - dx / 2, y - dy / 2, x + dx / 2, y + dy / 2, color, 2);
    polygon(
      [[x + dx / 2, y + dy / 2], ...[2.6, -2.6].map((turn) => [x + dx / 2 + 7 * Math.cos(angle + turn), y + dy / 2 + 7 * Math.sin(angle + turn)])],
      color,
    );
  }

  /** The usual symbols for sideways motion: a dot comes toward you, a cross goes away. */
  function motionSymbol(x, y, toward, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.stroke();
    if (toward) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      line(x - 4, y - 4, x + 4, y + 4, color, 1.5);
      line(x - 4, y + 4, x + 4, y - 4, color, 1.5);
    }
  }

  function draw() {
    if (!model) return;
    const { width, height } = container.getBoundingClientRect();
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    targets = [];
    const symbols = []; // hover areas for the movement symbols

    const { home, ends, elevation, quakes, fault, shape, others, plates, trueScale, simple } = model;
    // The simple view measures in the user's unit; the expert view stays in kilometers.
    const unit = simple ? model.unit : 'km';
    const per = kmPer(unit);
    const ink = cssVar('--ink');
    const muted = cssVar('--muted');
    const otherColor = cssVar('--fault');
    const faultColor = cssVar('--fault-selected');
    const surfaceColor = cssVar('--surface');
    area = { left: LEFT, top: TOP, right: width - RIGHT, bottom: height - BOTTOM };
    const plotW = area.right - area.left;
    const plotH = area.bottom - area.top;

    // The home framing: the selected extent fills the panel.
    if (highest === null && elevation) highest = Math.max(500, ...elevation.values.filter((v) => v !== null)) * 1.1;
    const high = highest ?? 1000;
    const skyH = Math.max(48, Math.round(height * 0.2));
    let perKmX = plotW / (home.x1 - home.x0);
    let perKmDown = (plotH - skyH) / home.depth;
    if (trueScale) perKmX = perKmDown = Math.min(perKmX, perKmDown);
    const startX = area.left + (plotW - (home.x1 - home.x0) * perKmX) / 2;
    const perMetre = skyH / high;

    // Screen positions, with zoom and pan applied.
    const { k } = camera;
    const x = (v) => area.left + camera.x + k * (startX - area.left + (v - home.x0) * perKmX);
    const seaY = area.top + camera.y + k * skyH;
    const yDepth = (km) => seaY + k * km * perKmDown;
    const yHeight = (m) => seaY - k * m * perMetre;
    const xAt = (px) => home.x0 + ((px - area.left - camera.x) / k - (startX - area.left)) / perKmX;
    const depthAt = (py) => (py - seaY) / (k * perKmDown);
    const heightAt = (py) => (seaY - py) / (k * perMetre);
    // Quake depths can be negative, meaning above sea level.
    const yQuake = (km) => (km >= 0 ? yDepth(km) : yHeight(-km * 1000));
    const ySurface = (m) => (m >= 0 ? yHeight(m) : yDepth(-m / 1000));
    const view = { x0: xAt(area.left), x1: xAt(area.right), depth: Math.max(0, depthAt(area.bottom)) };
    const surfaceAt = (v) => {
      if (!elevation) return seaY;
      const i = Math.round(((v - elevation.from) / (elevation.to - elevation.from)) * (elevation.values.length - 1));
      return ySurface(elevation.values[Math.max(0, Math.min(elevation.values.length - 1, i))] ?? 0);
    };

    const clip = () => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.left, area.top, plotW, plotH);
      ctx.clip();
    };
    clip();

    // Water from sea level down to the seafloor, then one body of ground from the surface down.
    const span = elevation ?? { from: view.x0, to: view.x1, values: [0, 0] };
    const sampleX = (i) => x(span.from + ((span.to - span.from) * i) / (span.values.length - 1));
    const profile = span.values.map((m, i) => [sampleX(i), ySurface(m ?? 0)]);
    const first = profile[0][0];
    const last = profile.at(-1)[0];
    polygon([[first, seaY], ...span.values.map((m, i) => [sampleX(i), ySurface(Math.min(0, m ?? 0))]), [last, seaY]], cssVar('--water'));
    const floor = Math.max(area.bottom, seaY);
    const ground = () => {
      ctx.beginPath();
      ctx.moveTo(first, floor);
      for (const [px, py] of profile) ctx.lineTo(px, py);
      ctx.lineTo(last, floor);
      ctx.closePath();
    };
    ctx.fillStyle = cssVar('--land');
    ground();
    ctx.fill();

    // The plate on the far side gets a second shade, split along the boundary.
    const boundary = plates?.path?.map(([v, depth]) => [x(v), depth === null ? area.top - 10 : yDepth(depth)]);
    if (boundary) {
      ctx.save();
      ground();
      ctx.clip();
      const far = Math.max(last, area.right) + 10;
      polygon([...boundary, [far, boundary.at(-1)[1]], [far, area.top - 10]], cssVar('--land-2'));
      ctx.restore();
    }
    if (simple) {
      // Earth that darkens in soft layers with depth.
      ctx.save();
      ground();
      ctx.clip();
      const step = Math.max(24, (floor - seaY) / 4);
      for (let i = 0; i < 4; i++) {
        ctx.globalAlpha = 0.07 * (i + 1);
        ctx.fillStyle = cssVar('--rock-mantle');
        ctx.beginPath();
        const top = seaY + step * (i + 0.4);
        ctx.moveTo(first, floor);
        for (let px = first; px <= last + 12; px += 12) ctx.lineTo(px, top + 4 * Math.sin(px / 47 + i * 2));
        ctx.lineTo(last, floor);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.strokeStyle = cssVar('--land-edge');
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    profile.forEach(([px, py], i) => ctx[i ? 'lineTo' : 'moveTo'](px, py));
    ctx.stroke();

    // Tick values are in the shown unit; positions are in kilometers.
    const depthTicks = niceTicks(Math.max(0, depthAt(area.top)) / per, view.depth / per, plotH / 50);
    ctx.globalAlpha = 0.25;
    for (const d of depthTicks) line(area.left, yDepth(d * per), area.right, yDepth(d * per), muted);
    ctx.globalAlpha = 1;
    line(area.left, seaY, area.right, seaY, muted, 1, [5, 4]);
    text('sea level', area.right - 6, seaY - 3, { align: 'right', baseline: 'bottom', color: muted, halo: true });
    if (simple && elevation) {
      // Name the water where there is enough of it to see.
      const wet = elevation.values.findIndex((m, i) => m !== null && ySurface(m) - seaY > 16 && sampleX(i) > area.left + 30 && sampleX(i) < area.right - 30);
      if (wet >= 0) text('Water', sampleX(wet), seaY + 9, { align: 'center', halo: true });
    }

    const shape_ = model.slab ? plateShape(model.slab.points) : null;
    if (shape_) {
      // A plate sinking beneath the cut: a thick slate-blue slab running from the seafloor down into the earth.
      const { down, ordered, trench } = shape_;
      const thick = Math.max(10, Math.min(40, home.depth * 0.18));
      const farEdge = down > 0 ? view.x0 - 50 : view.x1 + 50;
      const steps = 24;
      const flatX = Array.from({ length: steps + 1 }, (_, i) => farEdge + ((trench - farEdge) * i) / steps);
      const flatTop = flatX.map((v) => [x(v), surfaceAt(v)]);
      const flatBottom = flatTop.map(([px, py]) => [px, py + thick * perKmDown * k]);
      const slabTop = ordered.map(([px, pd]) => [x(px), yDepth(pd)]);
      const slabBottom = ordered.map(([px, pd], i) => {
        const before = ordered[Math.max(0, i - 1)];
        const after = ordered[Math.min(ordered.length - 1, i + 1)];
        const [tx, td] = [after[0] - before[0], after[1] - before[1]];
        const length = Math.hypot(tx, td) || 1;
        const [nx, nd] = down > 0 ? [-td / length, tx / length] : [td / length, -tx / length];
        return [x(px + nx * thick), yDepth(pd + nd * thick)];
      });
      const body = [...flatTop, ...slabTop];
      const underside = [...flatBottom, ...slabBottom];
      const teal = cssVar('--slab');
      const tealEdge = cssVar('--slab-edge');
      ctx.globalAlpha = 0.95;
      polygon([...body, ...[...underside].reverse()], teal);
      ctx.globalAlpha = 1;
      for (const edge of [body, underside]) {
        ctx.strokeStyle = tealEdge;
        ctx.lineWidth = 2;
        ctx.beginPath();
        edge.forEach(([px, py], i) => ctx[i ? 'lineTo' : 'moveTo'](px, py));
        ctx.stroke();
      }
      const bigArrow = (px, py, dx, dy) => {
        const length = Math.hypot(dx, dy) || 1;
        const [ux, uy] = [dx / length, dy / length];
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(Math.atan2(uy, ux));
        ctx.beginPath();
        ctx.moveTo(-length / 2, -5);
        ctx.lineTo(length / 2 - 12, -5);
        ctx.lineTo(length / 2 - 12, -11);
        ctx.lineTo(length / 2 + 6, 0);
        ctx.lineTo(length / 2 - 12, 11);
        ctx.lineTo(length / 2 - 12, 5);
        ctx.lineTo(-length / 2, 5);
        ctx.closePath();
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = tealEdge;
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      };
      const label = (value, px, py, color = '#fff') => {
        ctx.font = `700 ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = tealEdge;
        ctx.strokeText(value, px, py);
        ctx.fillStyle = color;
        ctx.fillText(value, px, py);
      };
      const names = model.plates?.left && model.plates?.right ? (down > 0 ? [model.plates.left, model.plates.right] : [model.plates.right, model.plates.left]) : [null, null];
      const sinkName = names[0] ? `${names[0]} Plate` : 'The sinking plate';
      // The plate before it dives, with its name and an arrow showing where it is heading.
      const flatMid = flatTop[Math.floor(steps * 0.45)];
      if (flatMid[0] > area.left + 50 && flatMid[0] < area.right - 50) {
        label(sinkName, flatMid[0], flatMid[1] + (thick * perKmDown * k) / 2 + 12);
        bigArrow(flatMid[0], flatMid[1] + (thick * perKmDown * k) / 2 - 8, down * 46, 0);
      }
      // The same plate partway down.
      const mid = Math.floor(ordered.length * 0.4);
      const [midTop, midBottom] = [slabTop[mid], slabBottom[mid]];
      const [after, before] = [slabTop[Math.min(slabTop.length - 1, mid + 2)], slabTop[Math.max(0, mid - 2)]];
      const [centerX, centerY] = [(midTop[0] + midBottom[0]) / 2, (midTop[1] + midBottom[1]) / 2];
      if (centerX > area.left + 20 && centerX < area.right - 20 && centerY > area.top && centerY < area.bottom) {
        bigArrow(centerX, centerY, (after[0] - before[0]) * 3 || 1, (after[1] - before[1]) * 3 || 1);
      }
      // The plate it dives under, pushing the other way.
      const landX = trench + down * Math.max(30, Math.abs(view.x1 - view.x0) * 0.16);
      const landDepth = Math.max(4, thick * 0.35);
      if (x(landX) > area.left + 50 && x(landX) < area.right - 50) {
        const px = x(landX);
        const py = Math.max(yDepth(landDepth), surfaceAt(landX) + 26);
        ctx.save();
        ctx.beginPath();
        ctx.rect(area.left, area.top, plotW, plotH);
        ctx.clip();
        bigArrow(px, py, -down * 46, 0);
        ctx.restore();
        text(names[1] ? `${names[1]} Plate` : 'The plate on top', px, py + 26, { align: 'center', halo: true, bold: true });
      }
      // Where the two plates collide.
      const meet = x(trench);
      if (meet > area.left + 10 && meet < area.right - 10) {
        line(meet, area.top + 20, meet, surfaceAt(trench), ink, 2, [6, 4]);
        text('Plates collide here', meet <= x(0) ? Math.max(area.left + 130, meet - 6) : Math.min(area.right - 130, meet + 6), area.top + 10, { align: meet <= x(0) ? 'right' : 'left', halo: true, bold: true });
      }
    }

    if (boundary && !shape_) {
      const below = boundary.slice(1);
      for (let i = 1; i < below.length; i++) line(...below[i - 1], ...below[i], ink, 1, [2, 4]);
    }

    {
      // Neighbouring faults, thin, for context.
      for (const hit of others) {
        const lean = sectionDip(hit.shape, hit.strike, model.heading);
        const v = hit.x;
        ctx.globalAlpha = hit.focus ? 1 : 0.65;
        const weight = hit.focus ? 2.5 : 1;
        if (lean) {
          const top = hit.shape.upper ?? 0;
          const parts = faultParts(hit.shape.upper, hit.shape.lowerBest, model.crustBase ?? 30);
          const bottom = parts.lockedTo;
          const at = (depth) => x(v + lean.side * offsetAtDepth(depth, lean.apparent(hit.shape.dipBest)));
          if (top > 0) line(x(v), surfaceAt(v), at(top), yDepth(top), otherColor, weight, [2, 3]);
          line(at(top), top > 0 ? yDepth(top) : surfaceAt(v), at(bottom), yDepth(bottom), otherColor, 1.5 * weight, hit.shape.lowerBest === null ? [6, 5] : []);
          if (parts.slidingTo > bottom) fadeLine(at(bottom), yDepth(bottom), at(parts.slidingTo), yDepth(parts.slidingTo), otherColor, 1.2 * weight);
          targets.push({ x1: x(v), y1: surfaceAt(v), x2: at(bottom), y2: yDepth(bottom), other: hit });
        } else {
          line(x(v), surfaceAt(v), x(v), surfaceAt(v) + 18, otherColor, 1.5 * weight, [3, 3]);
          targets.push({ x1: x(v), y1: surfaceAt(v), x2: x(v), y2: surfaceAt(v) + 18, other: hit });
        }
        ctx.globalAlpha = 1;
        if (hit.focus) {
          // Named where it enters the ground, kept inside the picture.
          const own = hit.feature.properties.name || 'Unnamed fault';
          // A fault beyond the edge gets an arrow pointing to where it is.
          const name = x(v) < area.left ? `← ${own} (off picture)` : x(v) > area.right ? `${own} (off picture) →` : own;
          ctx.font = `600 ${FONT}`;
          const half = ctx.measureText(name).width / 2 + 4;
          text(name, Math.max(area.left + 48 + half, Math.min(x(v), area.right - half)), surfaceAt(v) + 34, { align: 'center', halo: true, bold: true });
        }
      }

      // The selected fault, through the centre.
      if (model.showFault) {
      const x0 = x(0);
      const surface = surfaceAt(0);
      const lean = sectionDip(shape, model.strike, model.heading);
      if (lean) {
        const top = shape.upper ?? 0;
        const known = shape.lowerBest !== null;
        // The locked part is solid, or dashed when its bottom is only assumed (15 km); below it the sliding part fades out by the base of the crust.
        const parts = faultParts(shape.upper, shape.lowerBest, model.crustBase ?? 30);
        const bottom = parts.lockedTo;
        const at = (depth, dip = shape.dipBest) => x(lean.side * offsetAtDepth(depth, lean.apparent(dip)));
        const { min, max } = shape.dip ?? {};
        if (known && !shape.vertical && Number.isFinite(min) && Number.isFinite(max) && min !== max) {
          ctx.globalAlpha = 0.2;
          polygon([[at(top, min), yDepth(top)], [at(bottom, min), yDepth(bottom)], [at(bottom, max), yDepth(bottom)], [at(top, max), yDepth(top)]], otherColor);
          ctx.globalAlpha = 1;
        }
        const startY = top > 0 ? yDepth(top) : surface;
        if (top > 0) line(x0, surface, at(top), startY, faultColor, 2, [4, 4]);
        line(at(top), startY, at(bottom), yDepth(bottom), faultColor, 4, known ? [] : [8, 6]);
        if (parts.slidingTo > bottom) fadeLine(at(bottom), yDepth(bottom), at(parts.slidingTo), yDepth(parts.slidingTo), faultColor, 4);
        targets.push({ x1: at(top), y1: startY, x2: at(bottom), y2: yDepth(bottom), selected: true });
        if (known) line(at(bottom) - 9, yDepth(bottom), at(bottom) + 9, yDepth(bottom), faultColor, 2);

        const middle = top + (bottom - top) * 0.55;
        const mx = at(middle);
        const my = yDepth(middle);
        const sense = slipSense(fault.slip_type);
        // In a big picture of a sinking plate the fault is small, so its movement arrows and words are left to the side panel.
        const crowded = Boolean(shape_);
        if (sense.vertical && !shape.vertical && !crowded) {
          const dx = at(bottom) - at(top);
          const dy = yDepth(bottom) - startY;
          const length = 24 / (Math.hypot(dx, dy) || 1);
          const down = sense.vertical === 'normal' ? 1 : -1;
          // The block above the plane moves one way, the block below the other.
          arrow(mx + lean.side * 14, my - 12, dx * length * down, dy * length * down, ink);
          arrow(mx - lean.side * 14, my + 12, -dx * length * down, -dy * length * down, ink);
          const normal = sense.vertical === 'normal';
          symbols.push(
            { sx: mx + lean.side * 14, sy: my - 12, radius: 13, help: [normal ? SYMBOLS.upperDown : SYMBOLS.upperUp] },
            { sx: mx - lean.side * 14, sy: my + 12, radius: 13, help: [normal ? SYMBOLS.lowerUp : SYMBOLS.lowerDown] },
          );
        }
        if (sense.vertical && !shape.vertical && simple && !crowded) {
          const normal = sense.vertical === 'normal';
          text(normal ? 'moves down' : 'moves up', mx + lean.side * 30, my - 24, { align: lean.side > 0 ? 'left' : 'right', halo: true });
          text(normal ? 'moves up' : 'moves down', mx - lean.side * 30, my + 24, { align: lean.side > 0 ? 'right' : 'left', halo: true });
        }
        if (sense.lateral && !crowded) {
          const rightLateral = sense.lateral === 'right';
          const spread = sense.vertical ? 44 : 20;
          if (simple) {
            // Words in place of the geologist's symbols.
            for (const [side, toward] of [[-1, !rightLateral], [1, rightLateral]]) {
              const at = { align: side < 0 ? 'right' : 'left', halo: true, bold: true };
              text(toward ? '↓ Moving' : '↑ Moving', mx + side * (spread - 8), my - 8, at);
              text(toward ? 'toward you' : 'away from you', mx + side * (spread - 8), my + 8, at);
            }
          } else {
            motionSymbol(mx - spread, my, !rightLateral, ink);
            motionSymbol(mx + spread, my, rightLateral, ink);
          }
          const together = rightLateral ? SYMBOLS.right : SYMBOLS.left;
          symbols.push(
            { sx: mx - spread, sy: my, radius: 10, help: [!rightLateral ? SYMBOLS.toward : SYMBOLS.away], together },
            { sx: mx + spread, sy: my, radius: 10, help: [rightLateral ? SYMBOLS.toward : SYMBOLS.away], together },
          );
        }
        const tag = bottom;
        const narrow = plotW < 420;
        const reach = known
          ? `${narrow ? 'Reaches' : 'Fault reaches about'} ${distanceText(shape.lowerBest, unit)} ${narrow ? 'down' : 'deep'}`
          : narrow || model.slab ? 'Bottom depth unknown' : 'How deep the fault goes is unknown';
        const caption = simple ? reach : `${shape.vertical ? 'vertical' : `dips ${Math.round(shape.dipBest)}°`}${known ? ` to ${+shape.lowerBest.toFixed(1)} km` : ', bottom depth unknown'}`;
        const captionX = model.slab ? at(tag) - 12 - ctx.measureText(caption).width : at(tag) + 12;
        ctx.font = FONT;
        // Two lines where one would run off a narrow picture.
        const words = caption.split(' ');
        const half = Math.ceil(words.length / 2);
        const lines = captionX + ctx.measureText(caption).width > area.right ? [words.slice(0, half), words.slice(half)].map((w) => w.join(' ')) : [caption];
        lines.forEach((value, i) => text(value, Math.min(captionX, area.right - ctx.measureText(value).width - 4), yDepth(tag) + 4 + i * 15, { halo: true }));
      } else {
        line(x0, surface, x0, surface + 28, faultColor, 5);
        line(x0, surface + 28, x0, floor, faultColor, 1.5, [2, 8]);
        text(simple ? 'How it slopes underground is unknown' : 'angle underground not recorded', x0 + 8, Math.min(floor, area.bottom) - 12, { halo: true });
        targets.push({ x1: x0, y1: surface, x2: x0, y2: floor, selected: true });
      }
      polygon([[x0, surface], [x0 - 6, surface - 11], [x0 + 6, surface - 11]], faultColor);
      text(model.name, x0, Math.max(area.top + (shape_ ? 38 : 14), surface - 15), { align: 'center', baseline: 'bottom', halo: true, bold: true });
      }
    }

    // Earthquakes: the same dots, fading and labels as the map.
    const colors = depthColors();
    const labels = [];
    let shown = 0;
    let onPlane = 0;
    for (const item of quakes) {
      const { quake } = item;
      const px = x(item.x);
      const py = yQuake(quake.depth);
      if (px < area.left || px > area.right || py < area.top || py > area.bottom) continue;
      shown++;
      if (item.fromPlane !== null && item.fromPlane <= NEAR_KM) onPlane++;
      if (replay && quake.time > replay.now) continue;
      const radius = quakeRadius(quake.mag) * (simple ? 1.4 : 1);
      const age = replay ? replay.now - quake.time : 0;
      const alpha = replay ? fadeAlpha(age, replay.trail) : 0.9;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fillStyle = colors[depthClass(quake.depth)];
      ctx.fill();
      ctx.strokeStyle = surfaceColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // A dark rim keeps blue dots readable against the ground.
      ctx.beginPath();
      ctx.arc(px, py, radius + 1, 0, Math.PI * 2);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.7;
      ctx.stroke();
      ctx.globalAlpha = 1;
      const labelled = quake.mag > LABEL_ABOVE;
      if (labelled) labels.push({ quake, px, py, radius, alpha: replay ? labelAlpha(age, replay.trail) : 1 });
      targets.push({ x: px, y: py, radius, item });
    }
    // Added last, so the symbols win over the fault line they sit beside.
    targets.push(...symbols);
    for (const { quake, px, py, radius, alpha } of labels) {
      ctx.globalAlpha = alpha;
      text(`M ${magText(quake.mag)}`, px, py - radius - 8, { align: 'center', halo: true, bold: true });
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // Axes stay at the edges and follow the visible range.
    for (const d of depthTicks) {
      line(area.left - 4, yDepth(d * per), area.left, yDepth(d * per), muted);
      text(String(d), area.left - 7, yDepth(d * per), { align: 'right', color: muted });
    }
    const topHeight = heightAt(area.top);
    // The simple view has one scale: how deep.
    for (const m of simple ? [] : niceTicks(Math.max(0, heightAt(area.bottom)), topHeight, (Math.min(seaY, area.bottom) - area.top) / 28)) {
      line(area.right, yHeight(m), area.right + 4, yHeight(m), muted);
      text(m.toLocaleString(), area.right + 7, yHeight(m), { color: muted });
    }
    const unitName = unit === 'mi' ? 'Miles' : 'Km';
    text(simple ? `${unitName} deep` : 'Depth (km)', 4, TOP - 12, { color: muted });
    if (!simple) text('Elevation (m)', width - 4, TOP - 12, { align: 'right', color: muted });
    for (const v of niceTicks(view.x0 / per, view.x1 / per, plotW / 80)) {
      line(x(v * per), area.bottom, x(v * per), area.bottom + 4, muted);
      text(String(Math.abs(v)), x(v * per), area.bottom + 6, { align: 'center', baseline: 'top', color: muted });
    }
    line(area.left, area.bottom, area.right, area.bottom, muted);
    text(ends[0], area.left, area.bottom + 22, { baseline: 'top', bold: true });
    text(ends[1], area.right, area.bottom + 22, { align: 'right', baseline: 'top', bold: true });
    const stretched = perKmDown / perKmX;
    const ratio = stretched >= 10 ? Math.round(stretched) : +stretched.toFixed(1);
    text(
      simple ? `${unitName} from the fault` : `Distance from fault (km) · ${trueScale ? 'true scale below sea level' : `depth scale ×${ratio}`}`,
      area.left + plotW / 2, area.bottom + 22, { align: 'center', baseline: 'top', color: muted },
    );
    if (elevation === undefined) text('Loading terrain and water depth…', area.left + plotW / 2, TOP - 12, { align: 'center', color: muted });
    if (elevation === null) text('Terrain and water depth are unavailable.', area.left + plotW / 2, TOP - 12, { align: 'center', color: muted });

    // Plate names, for whichever sides are in view.
    if (plates && !model.slab) {
      const y = area.top + 6;
      const middleX = area.left + 44;
      if (boundary) {
        const split = boundary[1][0];
        if (split > middleX) text(`${plates.left} Plate`, middleX, y, { halo: true, bold: true });
        if (split < area.right - 44) text(`${plates.right} Plate`, area.right - 6, y, { align: 'right', halo: true, bold: true });
      } else if (plates.only) {
        text(`All on the ${plates.only} Plate`, middleX, y, { halo: true, bold: true });
      }
    }
    if (simple && shape_) {
      // A key: what a plate is, and what a fault is.
      const keyX = area.left + 12;
      const keyY = area.bottom - 40;
      ctx.save();
      ctx.globalAlpha = 0.9;
      polygon([[keyX, keyY - 6], [keyX + 20, keyY - 6], [keyX + 20, keyY + 6], [keyX, keyY + 6]], cssVar('--slab'));
      ctx.globalAlpha = 1;
      text("Plate: a giant slab of Earth's shell", keyX + 28, keyY, { halo: true });
      line(keyX, keyY + 22, keyX + 20, keyY + 22, faultColor, 3);
      text('Fault: a crack inside a plate', keyX + 28, keyY + 22, { halo: true });
      ctx.restore();
    }
    canvas.setAttribute('aria-label', `Cut across ${model.name} with ${shown} earthquakes in view. Arrow keys pan, plus and minus zoom.`);
    onView({ ...view, shown, onPlane });
  }

  /** Zooms about a screen point, keeping what is under it in place. */
  function zoomAt(factor, px = (area.left + area.right) / 2, py = (area.top + area.bottom) / 2) {
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.k * factor));
    const change = k / camera.k;
    camera = { k, x: px - area.left - (px - area.left - camera.x) * change, y: py - area.top - (py - area.top - camera.y) * change };
    tooltip.hidden = true;
    draw();
  }

  function pan(dx, dy) {
    camera = { ...camera, x: camera.x + dx, y: camera.y + dy };
    draw();
  }

  function reset() {
    camera = { k: 1, x: 0, y: 0 };
    draw();
  }

  control('+', 'Zoom in', () => zoomAt(1.5));
  control('−', 'Zoom out', () => zoomAt(1 / 1.5));
  control('⟲', 'Reset view', reset);

  const local = (event) => {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top, box };
  };

  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    onPick();
    const { x, y } = local(event);
    zoomAt(Math.exp(-Math.max(-300, Math.min(300, event.deltaY)) * 0.002), x, y);
  }, { passive: false });
  canvas.addEventListener('dblclick', (event) => {
    const { x, y } = local(event);
    zoomAt(event.shiftKey ? 0.5 : 2, x, y);
  });
  canvas.addEventListener('keydown', (event) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[event.key];
    if (move) pan(...move);
    else if (event.key === '+' || event.key === '=') zoomAt(1.5);
    else if (event.key === '-') zoomAt(1 / 1.5);
    else return;
    event.preventDefault();
  });
  const fingers = new Map(); // pointers currently down
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    drag = { x: event.clientX, y: event.clientY };
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Dragging still works while the pointer stays over the picture.
    }
    canvas.classList.add('dragging');
    tooltip.hidden = true;
  });
  let press = null; // where a possible tap started
  canvas.addEventListener('pointerdown', (event) => {
    press = fingers.size === 1 ? { x: event.clientX, y: event.clientY } : null;
    onPick();
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!press || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6) return;
    const { x: mx, y: my } = local(event);
    const reach = event.pointerType === 'touch' ? 14 : 8; // at least as far as hovering reaches
    const hit = targets.filter((t) => t.item && distanceTo(t, mx, my) <= reach).at(-1);
    if (hit) {
      tooltip.hidden = true;
      onPick(hit.item.quake, mx, my);
    }
  });
  const release = (event) => {
    fingers.delete(event.pointerId);
    drag = null;
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  function distanceTo(target, mx, my) {
    if (target.help) return Math.max(0, Math.hypot(target.sx - mx, target.sy - my) - target.radius);
    if (target.item) return Math.max(0, Math.hypot(target.x - mx, target.y - my) - target.radius);
    const dx = target.x2 - target.x1;
    const dy = target.y2 - target.y1;
    const t = Math.max(0, Math.min(1, ((mx - target.x1) * dx + (my - target.y1) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(target.x1 + t * dx - mx, target.y1 + t * dy - my);
  }

  canvas.addEventListener('pointermove', (event) => {
    if (fingers.size === 2 && fingers.has(event.pointerId)) {
      // Spread two fingers to zoom, slide them to move.
      const held = fingers.get(event.pointerId);
      const other = [...fingers].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(held.x - other.x, held.y - other.y);
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      const box = canvas.getBoundingClientRect();
      pan((event.clientX - held.x) / 2, (event.clientY - held.y) / 2);
      Object.assign(held, { x: event.clientX, y: event.clientY });
      if (before) zoomAt(after / before, (held.x + other.x) / 2 - box.left, (held.y + other.y) / 2 - box.top);
      drag = null;
      return;
    }
    if (drag) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag = { x: event.clientX, y: event.clientY };
      return pan(dx, dy);
    }
    const { x: mx, y: my, box } = local(event);
    let best = null;
    let bestDistance = 8;
    // Earthquakes come last in the list, so ties favor them.
    for (const target of targets) {
      const d = distanceTo(target, mx, my);
      if (d <= bestDistance) [best, bestDistance] = [target, d];
    }
    tooltip.hidden = !best;
    if (!best) return;
    if (best.help) {
      const [{ title, text: meaning }] = best.help;
      tooltip.replaceChildren(el('strong', null, title), el('div', null, meaning));
      if (best.together) tooltip.append(el('div', null, best.together));
      tooltip.append(el('div', 'muted', SYMBOLS.note));
    } else if (best.item && model.simple) {
      const { quake } = best.item;
      tooltip.replaceChildren(
        el('strong', null, `Magnitude ${magText(quake.mag)}`),
        el('div', 'muted', 'Click for details'),
      );
    } else if (best.item) {
      const { quake, across, fromPlane } = best.item;
      tooltip.replaceChildren(
        el('strong', null, `M ${magText(quake.mag)}`),
        el('div', null, quake.place),
        el('div', 'muted', `${shortTime(quake.time)} · ${depthText(quake.depth)}`),
        el('div', 'muted', `${Math.abs(across).toFixed(1)} km from the fault's surface line`),
      );
      if (fromPlane !== null) tooltip.append(el('div', 'muted', `${fromPlane.toFixed(1)} km from the modeled fault plane`));
    } else {
      const p = best.selected ? model.fault : best.other.feature.properties;
      tooltip.replaceChildren(
        el('strong', null, p.name || 'Unnamed fault'),
        el('div', 'muted', (model.simple ? plainMovement(p.slip_type) : p.slip_type?.replaceAll('_', ' ')) || 'Movement type not recorded'),
      );
    }
    tooltip.hidden = false;
    tooltip.style.left = `${Math.max(0, mx + 14 + tooltip.offsetWidth > box.width ? mx - 14 - tooltip.offsetWidth : mx + 14)}px`;
    tooltip.style.top = `${Math.max(0, Math.min(my - 10, box.height - tooltip.offsetHeight))}px`;
  });
  canvas.addEventListener('pointerleave', () => (tooltip.hidden = true));

  new ResizeObserver(draw).observe(container);
  onThemeChange(draw);

  return {
    /** Pass fresh to return to the home framing, for a new fault or direction of view. */
    render(next, { fresh = false } = {}) {
      model = next;
      tooltip.hidden = true;
      if (fresh) {
        camera = { k: 1, x: 0, y: 0 };
        highest = null;
      }
      draw();
    },
    setReplay(next) {
      replay = next;
      draw();
    },
  };
}
