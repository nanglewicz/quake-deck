// A rotatable block of ground around the fault, drawn on a plain canvas (orthographic,
// far things first). Coordinates are km east, north and up from the middle of the stretch.
import { depthClass, fadeAlpha, labelAlpha, quakeRadius, LABEL_ABOVE } from './core.mjs';
import { depthTicks } from './slab-body.mjs';
import { el, magText, depthText, shortTime, cssVar, depthColors } from './format.mjs';
import { onThemeChange } from './theme.mjs';
import { distanceText } from './plain.mjs';
import { kmPer, speedText } from './simple.mjs';
import { plainMovement } from './terms.mjs';
import { projector, recenter, pivotOn, zoomAt, pan, orbit, between } from './camera.mjs';

const FONT = '12px "Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
const PHONE_ZOOM = 2.5;
const HOME = { yaw: 335, pitch: 28, zoom: 1, x: 0, y: 0, pivot: null };
const GLIDE_MS = 280;
const KEY_STEP = 48; // pixels moved per arrow press
const RAD = Math.PI / 180;

export function createBlockCanvas(container, { onView, onPick, nearKm, onFault = () => {} }) {
  const canvas = el('canvas');
  canvas.setAttribute('role', 'img');
  canvas.tabIndex = 0;
  const tooltip = el('div', 'tooltip');
  tooltip.hidden = true;
  const bar = el('div', 'nav3d');
  const control = (label, name, action, group = bar) => {
    const button = el('button', null, label);
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    button.addEventListener('click', action);
    group.append(button);
    return button;
  };
  const group = () => {
    const box = el('div', 'segmented');
    bar.append(box);
    return box;
  };
  container.append(canvas, bar, tooltip);
  const ctx = canvas.getContext('2d');

  let model = null;
  let replay = null;
  let camera = { ...HOME };
  let tool = 'rotate'; // what a plain drag does
  let targets = [];
  let faultLines = []; // screen segments of neighbouring faults, for hovering
  let anchors = []; // points that can become the centre of rotation
  let view = { width: 0, height: 0, scale: 1 };
  let gliding = null;
  let focusLatest = false; // a phone opens zoomed in on the newest earthquake
  const pointers = new Map(); // fingers or buttons currently down

  function draw() {
    if (!model || container.hidden) return;
    const { width, height } = container.getBoundingClientRect();
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = FONT;
    targets = [];
    anchors = [];

    const { half, depth, exaggeration, terrain, plane, others, quakes, selectedTrace } = model;
    if (focusLatest) {
      focusLatest = false;
      const point = latestPoint();
      if (point) camera = { ...camera, pivot: point, x: 0, y: 0, zoom: PHONE_ZOOM };
    }
    faultLines = [];
    const ink = cssVar('--ink');
    const muted = cssVar('--muted');
    const surface = cssVar('--surface');
    const faultColor = cssVar('--fault');
    const pickColor = cssVar('--pick');
    const boundaryColor = cssVar('--boundary');
    const tall = depth * exaggeration;
    // Fit the block at any heading.
    const fit = Math.min((width * (width < 520 ? 1.05 : 0.86)) / (half * 2.83), // Leave room for the toolbar above and the help text below.
    Math.max(60, height - 116 - 2 * Math.max(0, bar.offsetHeight - 40)) / (half * 2.83 * 0.6 + tall)) * camera.zoom;
    // Until the view is moved, it turns around the middle of the block.
    camera.pivot ??= [0, 0, -tall / 2];
    view = { width, height, scale: fit };
    const toScreen = projector(camera, width, height, fit);
    /** [east, north, up] to screen x, y and nearness. */
    const project = ([e, n, up]) => toScreen([e, n, up * exaggeration]);
    const anchor = (point) => anchors.push({ ...project(point), point: [point[0], point[1], point[2] * exaggeration] });

    const path = (points, close) => {
      ctx.beginPath();
      points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p.x, p.y));
      if (close) ctx.closePath();
    };
    const stroke = (points, color, lineWidth = 1, dash = []) => {
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      path(points);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const label = (value, x, y, { color = ink, align = 'center', bold = false } = {}) => {
      ctx.font = bold ? `600 ${FONT}` : FONT;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = surface;
      ctx.lineWidth = 3;
      ctx.strokeText(value, x, y);
      ctx.fillStyle = color;
      ctx.fillText(value, x, y);
    };

    // The frame of the block: floor, corners and a depth scale on the left-most edge.
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
    const floor = corners.map(([e, n]) => project([e, n, -depth]));
    if (model.simple || model.crust) {
      // A cut block of earth: the far sides and the bottom are solid, the near sides stay open.
      const ground = (e, n) => (terrain ? (terrain.values[
        Math.round(((n + half) / (2 * half)) * (terrain.size - 1)) * terrain.size + Math.round(((e + half) / (2 * half)) * (terrain.size - 1))
      ] ?? 0) / 1000 : 0);
      const centre = project([0, 0, -depth / 2]).near;
      const flat = (points, color, alpha) => {
        const screen = points.map(project);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        path(screen, true);
        ctx.fill();
        // A hairline of the same colour hides the seams between neighbouring strips.
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      };
      /** A wall of the block in the plate view: a crust layer on top, in the colour of the plate there, and mantle below. */
      const crustWall = (edge, top) => {
        const { thick, colors } = model.crust;
        for (let k = 0; k < edge.length - 1; k++) {
          const [p, q] = [edge[k], edge[k + 1]];
          const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          // Where the sinking plate lies close under the ground, the crust is only as thick as the ground above it.
          const ct = Math.min(thick, depth, model.slabTopAt?.(mid[0], mid[1]) ?? thick);
          const cell = terrain ? Math.round(((mid[1] + half) / (2 * half)) * (terrain.size - 1)) * terrain.size + Math.round(((mid[0] + half) / (2 * half)) * (terrain.size - 1)) : 0;
          flat([[p[0], p[1], top[k][2]], [q[0], q[1], top[k + 1][2]], [q[0], q[1], -ct], [p[0], p[1], -ct]], colors[terrain?.cells?.[cell] ?? 0] ?? colors[0], 0.95);
          const split = -(ct + depth) / 2;
          flat([[p[0], p[1], -ct], [q[0], q[1], -ct], [q[0], q[1], split], [p[0], p[1], split]], 'hsl(22 34% 34%)', 0.92);
          flat([[p[0], p[1], split], [q[0], q[1], split], [q[0], q[1], -depth], [p[0], p[1], -depth]], 'hsl(18 36% 24%)', 0.92);
        }
      };
      const fill = (points, shade) => {
        const screen = points.map(project);
        ctx.fillStyle = cssVar('--land');
        path(screen, true);
        ctx.fill();
        ctx.globalAlpha = shade;
        ctx.fillStyle = '#6b3f1d';
        path(screen, true);
        ctx.fill();
        ctx.globalAlpha = 1;
      };
      if (camera.pitch > 0) fill(corners.map(([e, n]) => [e, n, -depth]), 0.4);
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % 4];
        if (project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, -depth / 2]).near >= centre) return;
        const edge = Array.from({ length: 21 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20]);
        const top = edge.map(([e, n]) => [e, n, ground(e, n)]);
        if (model.crust) return crustWall(edge, top);
        // Three layers, darker further down.
        for (let layer = 0; layer < 3; layer++) {
          const upper = layer ? [[b[0], b[1], (-depth * layer) / 3], [a[0], a[1], (-depth * layer) / 3]] : [...top].reverse();
          const lower = [[a[0], a[1], (-depth * (layer + 1)) / 3], [b[0], b[1], (-depth * (layer + 1)) / 3]];
          fill([...upper, ...lower], 0.06 + layer * 0.12);
        }
      });
    }
    stroke([...floor, floor[0]], muted, 1);
    for (const [e, n] of corners) stroke([project([e, n, 0]), project([e, n, -depth])], muted, 1, [3, 4]);

    const items = []; // everything else, sorted by nearness
    const add = (near, paint) => items.push({ near, paint });
    const face = (points, color, alpha, edge) => {
      const screen = points.map(project);
      add(screen.reduce((s, p) => s + p.near, 0) / screen.length, () => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        path(screen, true);
        ctx.fill();
        if (edge) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      });
    };
    const segment = (a, b, color, lineWidth, dash, alpha = 1) => {
      const screen = [project(a), project(b)];
      add((screen[0].near + screen[1].near) / 2 + 0.05, () => {
        ctx.globalAlpha = alpha;
        stroke(screen, color, lineWidth, dash);
        ctx.globalAlpha = 1;
      });
    };

    // Ground surface, shaded by plate, with water at sea level where the ground is below it.
    const heightAt = (e, n) => {
      if (!terrain) return 0;
      const clamp = (v) => Math.max(0, Math.min(terrain.size - 1, Math.round(((v + half) / (2 * half)) * (terrain.size - 1))));
      return (terrain.values[clamp(n) * terrain.size + clamp(e)] ?? 0) / 1000;
    };
    if (terrain && model.showSurface) {
      const { size, values, plates } = terrain;
      const step = (2 * half) / (size - 1);
      const shades = [cssVar('--land'), cssVar('--land-2')];
      for (let row = 0; row < size - 1; row++) {
        for (let col = 0; col < size - 1; col++) {
          const quad = [[col, row], [col + 1, row], [col + 1, row + 1], [col, row + 1]].map(([c, r]) => [
            -half + c * step, -half + r * step, (values[r * size + c] ?? 0) / 1000,
          ]);
          const height_ = quad.reduce((s, p) => s + p[2], 0) / 4;
          // Light the slopes from the north-west so relief reads at any angle.
          const slope = (quad[0][2] + quad[3][2] - quad[1][2] - quad[2][2]) / 2 + (quad[0][2] + quad[1][2] - quad[2][2] - quad[3][2]) / 2;
          const shade = shades[plates[row * size + col] ? 1 : 0];
          face(quad, shade, 0.5, false);
          anchor(quad[0]);
          if (Math.abs(slope) > 0.02) face(quad, slope > 0 ? '#000' : '#fff', Math.min(0.22, Math.abs(slope) * exaggeration * 0.12), false);
          if (height_ < 0) face(quad.map(([e, n]) => [e, n, 0]), cssVar('--water'), 0.35, false);
        }
      }
    }

    // Faults. The one chosen is a solid violet plane; the nearest two are orange planes; the rest are faint lines to click.
    for (const other of others) {
      const { trace } = other;
      for (let i = 1; i < trace.length; i++) {
        const [a, b] = [trace[i - 1], trace[i]];
        const ends = [[a[0], a[1], heightAt(...a) + 0.05], [b[0], b[1], heightAt(...b) + 0.05]];
        if (other.shown) segment(...ends, faultColor, other.focus ? 4 : 2.5, [], 1);
        else segment(...ends, faultColor, 1, [], 0.4);
        faultLines.push({ line: ends.map(project), other });
      }
      if (!other.shown || !other.plane) continue;
      const { top, bottom, known } = other.plane;
      const dash = known ? [] : [6, 5];
      for (let i = 1; i < top.length; i++) {
        face([top[i - 1], top[i], bottom[i], bottom[i - 1]], faultColor, other.focus ? 0.6 : 0.38, false);
        segment(bottom[i - 1], bottom[i], faultColor, other.focus ? 3 : 1.4, dash, 0.85);
        faultLines.push({ line: [project(bottom[i - 1]), project(bottom[i])], other });
      }
      for (const i of [0, top.length - 1]) segment(top[i], bottom[i], faultColor, 1.2, dash, 0.75);
    }
    // Where two plates meet: a line on the ground and, when no plate dives here, a thin wall down through the block.
    for (const run of model.boundary ?? []) {
      for (let i = 1; i < run.length; i++) {
        const [a, b] = [run[i - 1], run[i]];
        const [top0, top1] = [[a[0], a[1], heightAt(...a) + 0.1], [b[0], b[1], heightAt(...b) + 0.1]];
        segment(top0, top1, boundaryColor, 4.5, []);
        if (!model.slabSolid) face([top0, top1, [b[0], b[1], -depth], [a[0], a[1], -depth]], boundaryColor, 0.14, false);
      }
    }
    for (let i = 1; model.showFault && i < selectedTrace.length; i++) {
      const [a, b] = [selectedTrace[i - 1], selectedTrace[i]];
      const ends = [[a[0], a[1], heightAt(...a) + 0.1], [b[0], b[1], heightAt(...b) + 0.1]];
      // A thick crack across the ground, with a dark edge so it stands out on any surface.
      segment(...ends, ink, 9, [], 0.4);
      segment(...ends, pickColor, 6, []);
    }

    for (const [e, n] of selectedTrace) anchor([e, n, heightAt(e, n)]);
    if (plane) plane.bottom.forEach(anchor);

    // The fault plane: a solid sheet from the crack down to where the fault ends.
    if (model.showFault && plane) {
      const { top, bottom, known } = plane;
      for (let i = 1; i < top.length; i++) {
        face([top[i - 1], top[i], bottom[i], bottom[i - 1]], pickColor, 0.62, false);
        segment(bottom[i - 1], bottom[i], pickColor, 2.5, known ? [] : [7, 5]);
      }
      for (const i of [0, top.length - 1]) segment(top[i], bottom[i], pickColor, 2, known ? [] : [7, 5]);
    }

    const colors = depthColors();
    const dots = []; // earthquakes are painted last, on top of the ground, faults and plates
    const labels = [];
    let shown = 0;
    let onPlane = 0;
    // A plate sinking underground: a solid slab, one colour, clipped to the block.
    if (model.slabSolid) {
      const shade = { top: 'hsl(190 58% 46%)', bottom: 'hsl(195 55% 27%)', side: 'hsl(195 55% 33%)', cap: 'hsl(193 52% 38%)' };
      for (const { points, kind } of model.slabSolid.faces) face(points, shade[kind], kind === 'top' ? 0.9 : 0.94, kind === 'top');
      const tops = model.slabSolid.faces.filter((f) => f.kind === 'top');
      // The name sits on the slab, in the middle of the picture, where it is deepest.
      const centres = tops.map(({ points }) => ({ point: points[0], at: project(points[0]) })).filter(({ at }) => at.x > width * 0.35 && at.x < width * 0.65);
      const spot = (centres.length ? centres : tops.map(({ points }) => ({ point: points[0], at: project(points[0]) }))).reduce((best, c) => (c.at.y > best.at.y ? c : best));
      add(1e9, () => label(model.slabName ?? 'Sinking plate', spot.at.x, spot.at.y - 6, { bold: true }));
    }
    for (const item of quakes) {
      const { quake } = item;
      if (quake.depth > depth) continue;
      shown++;
      if (item.fromPlane !== null && item.fromPlane <= nearKm) onPlane++;
      if (replay && quake.time > replay.now) continue;
      const at = project([item.east, item.north, -quake.depth]);
      const radius = quakeRadius(quake.mag) * (model.simple ? 1.4 : 1);
      const age = replay ? replay.now - quake.time : 0;
      const alpha = replay ? fadeAlpha(age, replay.trail) : 0.92;
      dots.push({ near: at.near, paint: () => {
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(at.x, at.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = colors[depthClass(quake.depth)];
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.globalAlpha = 1;
      } });
      if (quake.mag > LABEL_ABOVE) labels.push({ quake, at, radius, alpha: replay ? labelAlpha(age, replay.trail) : 1 });
      targets.push({ ...at, radius, item, point: [item.east, item.north, -quake.depth * exaggeration] });
    }

    items.sort((a, b) => a.near - b.near).forEach((item) => item.paint());
    dots.sort((a, b) => a.near - b.near).forEach((dot) => dot.paint());

    for (const { quake, at, radius, alpha } of labels) {
      ctx.globalAlpha = alpha;
      label(`M ${magText(quake.mag)}`, at.x, at.y - radius - 8, { bold: true });
    }
    ctx.globalAlpha = 1;

    // Compass points around the surface, and the depth scale.
    const reach = half * 1.12;
    for (const [name, e, n] of [['N', 0, reach], ['E', reach, 0], ['S', 0, -reach], ['W', -reach, 0]]) {
      const p = project([e, n, 0]);
      label(name, p.x, p.y, { bold: true });
    }
    const [e, n] = corners.reduce((best, c) => (project([...c, 0]).x < project([...best, 0]).x ? c : best));
    const unit = model.simple ? model.unit : 'km';
    const per = kmPer(unit);
    for (const d of [0, ...depthTicks(depth, unit)]) {
      const p = project([e, n, -d * per]);
      stroke([p, { x: p.x - 5, y: p.y }], muted);
      label(`${d} ${unit === 'mi' ? 'mi' : 'km'}`, p.x - 8, p.y, { color: muted, align: 'right' });
    }
    // Plate motion: one quiet arrow on each side, lying on the ground.
    const heading = model.arrows?.list ?? [];
    for (const { east, north, azimuth } of heading) {
      const length = half * 0.4;
      const step = [Math.sin(azimuth * RAD) * length, Math.cos(azimuth * RAD) * length];
      const at = (t, side = 0) => {
        const e = east + step[0] * t - step[1] * side;
        const n = north + step[1] * t + step[0] * side;
        const p = project([e, n, heightAt(e, n) + 0.2]);
        // Drawn just below the plate name, so neither hides the other.
        return { x: p.x, y: p.y + 26 };
      };
      const [from, tip] = [at(-0.5), at(0.5)];
      ctx.globalAlpha = 0.6;
      stroke([from, tip], ink, 2);
      stroke([at(0.28, 0.12), tip, at(0.28, -0.12)], ink, 2);
      ctx.globalAlpha = 1;
    }
    canvas.dataset.plateArrows = JSON.stringify(heading.map((a) => [a.plate, a.azimuth]));
    const caption = { together: 'push together', apart: 'pull apart', past: 'slide past each other' };
    if (model.arrows && width > 520) label(`${model.arrows.dives ? 'Arrows: the plates push together, one diving beneath the other, ' : `Arrows: the plates ${caption[model.arrows.kind]} `}${model.simple ? speedText(model.arrows.speed, model.unit) : `about ${Math.round(model.arrows.speed)} mm a year`}`, width / 2, height - 28, { color: muted });
    // Plate names keep clear of each other and of the compass letters.
    const placed = [[0, reach], [reach, 0], [0, -reach], [-reach, 0]].map(([e, n]) => ({ ...project([e, n, 0]), width: 75 }));
    // The chosen fault's name is written first, and the plate names keep clear of it.
    if (model.showFault && selectedTrace.length) {
      const [e1, n1] = selectedTrace[Math.floor(selectedTrace.length / 2)];
      const p = project([e1, n1, heightAt(e1, n1) + 0.1]);
      const x = Math.max(70, Math.min(p.x, width - 70));
      label(model.name, x, p.y - 14, { color: pickColor, bold: true });
      placed.push({ x, y: p.y - 14, width: 120 });
    }
    terrain?.names.forEach(({ name, east, north }) => {
      const p = project([east, north, heightAt(east, north) + 0.3]);
      const highest = bar.offsetTop + bar.offsetHeight + 9; // below the toolbar
      const taken = (at) => placed.some((q) => Math.abs(q.x - p.x) < q.width && Math.abs(q.y - at) < 15);
      let y = p.y - 8;
      while (y > highest && taken(y)) y -= 16;
      y = Math.max(y, highest);
      while (taken(y)) y += 16;
      placed.push({ x: p.x, y, width: 130 });
      label(`${name} Plate`, p.x, y, { bold: true });
    });
    if (model.boundary?.length) {
      const run = model.boundary.reduce((best, r) => (r.length > best.length ? r : best));
      const [e1, n1] = run[Math.floor(run.length / 2)];
      const p = project([e1, n1, heightAt(e1, n1) + 0.1]);
      label('Plate boundary', p.x, p.y - 12, { color: boundaryColor, bold: true });
    }
    const pointed = others.find((other) => other.focus);
    if (pointed) {
      const [e, n] = pointed.trace[Math.floor(pointed.trace.length / 2)];
      const p = project([e, n, heightAt(e, n)]);
      label(pointed.name, Math.max(70, Math.min(p.x, width - 70)), p.y + 14, { bold: true });
    }
    const status = terrain === undefined ? ' · loading terrain…' : terrain === null ? ' · terrain unavailable' : '';
    const help = window.matchMedia('(pointer: coarse)').matches
      ? (tool === 'rotate' ? 'Drag: rotate · Two fingers: move, zoom' : 'Drag: move · Pinch: zoom')
      : tool === 'rotate'
      ? 'Drag: rotate · Right-drag: move · Scroll: zoom · Double-click: centre here'
      : 'Drag or scroll: move · Shift-drag: rotate · Pinch or + −: zoom';
    if (height > 300 || status) label(`${help}${model.simple ? '' : ` · vertical ×${exaggeration}`}${status}`, width / 2, height - 12, { color: muted });
    // Read by the automated check.
    canvas.dataset.camera = JSON.stringify(camera);
    canvas.setAttribute('aria-label', `Three-dimensional view around ${model.name} with ${shown} earthquakes. Arrow keys move, Shift with arrows rotates, plus and minus zoom, Home resets.`);
    onView({ shown, onPlane, depth });
  }

  function show(next) {
    camera = next;
    draw();
  }
  const stopGlide = () => {
    cancelAnimationFrame(gliding);
    gliding = null;
  };
  /** Eases to a new viewpoint, so it is clear how the two relate. */
  function glide(to) {
    stopGlide();
    if (!camera.pivot || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return show(to);
    const from = camera;
    const target = { ...to, pivot: to.pivot ?? [0, 0, (-model.depth * model.exaggeration) / 2] };
    let started = null;
    const step = (time) => {
      started ??= time;
      const t = Math.min(1, (time - started) / GLIDE_MS);
      show(between(from, target, 1 - (1 - t) ** 3));
      gliding = t < 1 ? requestAnimationFrame(step) : null;
    };
    gliding = requestAnimationFrame(step);
  }
  const act = (next) => {
    stopGlide();
    show(next);
  };
  const zoomBy = (factor, dx, dy) => {
    onPick();
    act(zoomAt(camera, factor, dx, dy));
  };
  const move = (dx, dy) => act(pan(camera, dx, dy));
  /** Turns around whatever is in the middle of the screen. */
  const turn = (yaw, pitch) => act(orbit(recenter(camera, view.scale), yaw, pitch));
  const reset = () => glide({ ...HOME });
  /** Where the newest earthquake that is shown sits in the block, or null. */
  const latestPoint = () => {
    let latest = null;
    for (const item of model?.quakes ?? []) {
      if (item.quake.depth > model.depth) continue;
      if (!latest || item.quake.time > latest.quake.time) latest = item;
    }
    return latest && [latest.east, latest.north, -latest.quake.depth * model.exaggeration];
  };
  /** Moves the middle of the view to the newest earthquake that is shown. */
  const centerLatest = () => {
    onPick();
    const point = latestPoint();
    if (!point) return;
    const here = pivotOn(camera, point, view.scale);
    camera = here;
    glide({ ...here, x: 0, y: 0, zoom: Math.max(here.zoom, 2) });
  };
  const preset = (yaw, pitch) => glide({ ...HOME, zoom: camera.zoom, yaw: ((yaw % 360) + 360) % 360, pitch, pivot: null });

  const tools = group();
  const choose = (next) => {
    tool = next;
    for (const button of tools.children) button.setAttribute('aria-pressed', String(button.dataset.tool === next));
    canvas.classList.toggle('moving', next === 'move');
    draw();
  };
  for (const [id, label, name] of [['rotate', 'Rotate', 'Drag turns the view'], ['move', 'Move', 'Drag and scroll move the view']]) {
    const button = control(label, name, () => choose(id), tools);
    button.dataset.tool = id;
    button.setAttribute('aria-pressed', String(id === tool));
  }
  // The view buttons sit right beside Rotate and Move; the zoom buttons wrap to the next row if space is short.
  const views = group();
  control('Top', 'Look straight down, north up', () => preset(0, 90), views);
  control('Side', 'Face the fault', () => preset(model.heading, 0), views);
  control('Bottom', 'Look up from underneath', () => preset(0, -90), views);
  control('Center', 'Center the view on the latest earthquake', centerLatest, views);
  const zooms = group();
  control('+', 'Move the camera closer', () => zoomBy(1.4), zooms);
  control('−', 'Move the camera back', () => zoomBy(1 / 1.4), zooms);

  const fromMiddle = (clientX, clientY) => {
    const box = canvas.getBoundingClientRect();
    return [clientX - box.left - box.width / 2, clientY - box.top - box.height / 2];
  };

  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 32 : 1;
    let [dx, dy] = [event.deltaX * unit, event.deltaY * unit];
    // A trackpad pinch arrives as a wheel with Ctrl held.
    const pinch = event.ctrlKey;
    if (!pinch && (tool === 'move' || event.shiftKey || dx !== 0)) {
      if (event.shiftKey && dx === 0) [dx, dy] = [dy, 0];
      return move(-dx, -dy);
    }
    const limited = Math.max(-300, Math.min(300, dy));
    zoomBy(Math.exp(-limited * (pinch ? 0.01 : 0.002)), ...fromMiddle(event.clientX, event.clientY));
  }, { passive: false });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('keydown', (event) => {
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    // Arrows move the viewpoint, so the picture shifts the opposite way.
    if (arrow && event.shiftKey) turn(arrow[0] * 10, -arrow[1] * 6);
    else if (arrow) move(-arrow[0] * KEY_STEP, -arrow[1] * KEY_STEP);
    else if (event.key === '+' || event.key === '=') zoomBy(1.4);
    else if (event.key === '-') zoomBy(1 / 1.4);
    else if (event.key === 'Home' || event.key === '0') reset();
    else return;
    event.preventDefault();
  });
  canvas.addEventListener('dblclick', (event) => {
    onPick();
    const box = canvas.getBoundingClientRect();
    const [mx, my] = [event.clientX - box.left, event.clientY - box.top];
    const closest = (list, reach) => list
      .map((p) => ({ p, gap: Math.hypot(p.x - mx, p.y - my) - (p.radius ?? 0) }))
      .filter(({ gap }) => gap <= reach)
      .sort((a, b) => a.gap - b.gap || b.p.near - a.p.near)[0]?.p;
    // An earthquake if one is under the pointer, otherwise the ground or fault.
    const found = closest(targets, 8) ?? closest(anchors, 40);
    if (!found) return;
    const here = pivotOn(camera, found.point, view.scale);
    camera = here;
    glide({ ...here, x: 0, y: 0, zoom: Math.min(30, here.zoom * 1.5) });
  });
  /** The neighbouring fault whose line passes within reach pixels of a point, if any. */
  const faultAt = (mx, my, reach) => faultLines.find(({ line: [a, b] }) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((mx - a.x) * dx + (my - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(a.x + t * dx - mx, a.y + t * dy - my) <= reach;
  })?.other;
  let press = null; // where a possible tap on an earthquake started
  canvas.addEventListener('pointerup', (event) => {
    if (!press || event.button !== 0 || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6) return;
    const box = canvas.getBoundingClientRect();
    const [mx, my] = [event.clientX - box.left, event.clientY - box.top];
    const reach = event.pointerType === 'touch' ? 14 : 8; // at least as far as hovering reaches
    const hit = targets.filter((t) => Math.hypot(t.x - mx, t.y - my) - t.radius <= reach).sort((a, b) => b.near - a.near)[0];
    if (hit) {
      tooltip.hidden = true;
      onPick(hit.item.quake, mx, my);
      return;
    }
    // A faint fault line switches that fault on.
    const line = faultAt(mx, my, event.pointerType === 'touch' ? 12 : 6);
    if (line && !line.shown) {
      tooltip.hidden = true;
      onFault(line.feature);
    }
  });
  canvas.addEventListener('pointerdown', (event) => {
    stopGlide();
    press = pointers.size ? null : { x: event.clientX, y: event.clientY };
    onPick();
    const pans = tool === 'move' ? !event.shiftKey : event.shiftKey || event.button !== 0;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, pans: pans || (tool === 'move' && event.button !== 0) });
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Dragging still works while the pointer stays over the picture.
    }
    canvas.classList.add('dragging');
    tooltip.hidden = true;
  });
  const release = (event) => {
    pointers.delete(event.pointerId);
    if (!pointers.size) canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('lostpointercapture', release);
  canvas.addEventListener('pointermove', (event) => {
    const held = pointers.get(event.pointerId);
    if (held) {
      const [dx, dy] = [event.clientX - held.x, event.clientY - held.y];
      if (pointers.size === 2) {
        // Two fingers: spread to zoom, slide to move.
        const other = [...pointers].find(([id]) => id !== event.pointerId)[1];
        const before = Math.hypot(held.x - other.x, held.y - other.y);
        const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
        const middle = fromMiddle((event.clientX + other.x) / 2, (event.clientY + other.y) / 2);
        Object.assign(held, { x: event.clientX, y: event.clientY });
        return act(zoomAt(pan(camera, dx / 2, dy / 2), before ? after / before : 1, ...middle));
      }
      Object.assign(held, { x: event.clientX, y: event.clientY });
      if (!dx && !dy) return;
      return held.pans ? move(dx, dy) : turn(dx * 0.4, dy * 0.3);
    }
    const box = canvas.getBoundingClientRect();
    const mx = event.clientX - box.left;
    const my = event.clientY - box.top;
    let best = null;
    for (const target of targets) {
      const d = Math.hypot(target.x - mx, target.y - my) - target.radius;
      if (d <= 6 && (!best || target.near > best.near)) best = target;
    }
    const fault = best ? null : faultAt(mx, my, 5);
    tooltip.hidden = !best && !fault;
    if (fault) {
      tooltip.replaceChildren(
        el('strong', null, fault.name),
        el('div', 'muted', fault.shown ? ((model.simple ? plainMovement(fault.movement) : fault.movement?.replaceAll('_', ' ')) || 'Movement type not recorded') : 'Click to show this fault'),
      );
    } else if (best && model.simple) {
      tooltip.replaceChildren(el('strong', null, `Magnitude ${magText(best.item.quake.mag)}`), el('div', 'muted', 'Click for details'));
    } else if (best) {
      const { quake, fromPlane } = best.item;
      tooltip.replaceChildren(
        el('strong', null, `M ${magText(quake.mag)}`),
        el('div', null, quake.place),
        el('div', 'muted', `${shortTime(quake.time)} · ${depthText(quake.depth)}`),
      );
      if (fromPlane !== null) tooltip.append(el('div', 'muted', `${fromPlane.toFixed(1)} km from the modeled fault plane`));
    } else return;
    tooltip.style.left = `${Math.max(0, mx + 14 + tooltip.offsetWidth > box.width ? mx - 14 - tooltip.offsetWidth : mx + 14)}px`;
    tooltip.style.top = `${Math.max(0, Math.min(my - 10, box.height - tooltip.offsetHeight))}px`;
  });
  canvas.addEventListener('pointerleave', () => (tooltip.hidden = true));

  new ResizeObserver(draw).observe(container);
  onThemeChange(draw);

  return {
    render(next, { fresh = false, reframe = false } = {}) {
      model = next;
      tooltip.hidden = true;
      if (fresh) {
        stopGlide();
        camera = { ...HOME };
        focusLatest = model.level === 0 && window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)').matches;
      } else if (reframe) {
        // A bigger or smaller block: keep the angle, but start again from its middle.
        stopGlide();
        camera = { ...camera, pivot: null, x: 0, y: 0, zoom: 1 };
      }
      draw();
    },
    setReplay(next) {
      replay = next;
      draw();
    },
  };
}
