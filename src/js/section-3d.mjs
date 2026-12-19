// A rotatable block of ground around the fault, drawn on a plain canvas (orthographic,
// far things first). Coordinates are km east, north and up from the middle of the stretch.
import { depthClass, fadeAlpha, labelAlpha, quakeRadius, LABEL_ABOVE } from './core.mjs';
import { depthTicks } from './slab-body.mjs';
import {
  enlargedSlip, SLIP_K_KM, pieceOffsets, signedDistance, surfaceDistance, clipSurface, clipLine, pointOnSurface, shakeAt, shakeStrength, ripplesAt,
  SHAKE_SECONDS, RIPPLE_SECONDS,
} from './quake-motion.mjs';
import { el, magText, depthText, shortTime, cssVar, depthColors } from './format.mjs';
import { onThemeChange } from './theme.mjs';
import { distanceText } from './plain.mjs';
import { kmPer, speedText } from './simple.mjs';
import { plainMovement } from './terms.mjs';
import { projector, recenter, pivotOn, zoomAt, pan, orbit, between } from './camera.mjs';

const FONT = '12px "Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
const PHONE_ZOOM = 2.5;
const SLIP_CAP = 0.05; // the most the two sides move apart in all, as a share of the block half-width
const HOME = { yaw: 335, pitch: 28, zoom: 1, x: 0, y: 0, pivot: null };
const GLIDE_MS = 280;
const KEY_STEP = 48; // pixels moved per arrow press
const RAD = Math.PI / 180;
const SHAKE_PX = 6; // the shake of a magnitude 5 quake, in pixels

export function createBlockCanvas(container, { onView, onPick, nearKm, onFault = () => {}, onStep = () => {} }) {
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
  let finishedAt = 0; // when the replay reached its end, for the arrows to fade out from
  let slipShown = new Map(); // the slip drawn now on each fault, which eases toward the slip of the quakes so far
  let slipAt = 0; // when it was last eased
  const appeared = new Map(); // quake -> when (ms) it popped up in the replay, for the shake, ripples and arrow surge
  let lastReplayTime = 0;
  let redrawing = false;
  let outline = []; // screen edges of the box of the step before, which zooms back in when clicked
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
    outline = [];
    const { half, depth, exaggeration, terrain, plane, others, quakes, selectedTrace } = model;
    // When each quake popped up in the replay, in real time. One that was already old when first drawn (a jump in the
    // slider) does not shake or ripple.
    const nowMs = performance.now();
    if (!replay || replay.now < lastReplayTime - 1) appeared.clear();
    lastReplayTime = replay ? replay.now : 0;
    let busy = false;
    if (replay) {
      for (const item of quakes) {
        if (item.quake.time > replay.now || appeared.has(item.quake)) continue;
        const fresh = replay.now - item.quake.time <= replay.trail * 0.25;
        appeared.set(item.quake, fresh ? nowMs : -1e9);
        if (fresh) {
        }
      }
    }
    const ageOf = (quake) => (appeared.has(quake) ? (nowMs - appeared.get(quake)) / 1000 : Infinity);
    // The whole block shakes for a moment when a quake of magnitude 4 or more strikes.
    ctx.save();
    if (replay && model.rotate) {
      let [dx, dy] = [0, 0];
      for (const { quake } of quakes) {
        // Every quake shakes the block, and a bigger one shakes it more.
        const [x, y] = shakeAt(ageOf(quake), quake.mag);
        dx += x;
        dy += y;
        if (ageOf(quake) < SHAKE_SECONDS) busy = true;
      }
      if (dx || dy) ctx.translate(dx * SHAKE_PX, dy * SHAKE_PX);
    }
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
    const pickColor = cssVar('--fault-selected');
    const boundaryColor = cssVar('--boundary');
    const tall = depth * exaggeration;
    // Fit the block at any heading.
    const fit = Math.min((width * (width < 520 ? 1.05 : 0.86)) / (half * 2.83), // Leave room for the toolbar above and the help text below.
    Math.max(60, height - 116 - 2 * Math.max(0, bar.offsetHeight - 40)) / (half * 2.83 * 0.6 + tall)) * camera.zoom;
    // Until the view is moved, it turns around the middle of the block.
    camera.pivot ??= [0, 0, -tall / 2];
    view = { width, height, scale: fit };
    const toScreen = projector(camera, width, height, fit);
    /** [east, north, up] to screen x, y and nearness, where the ground is not moved. */
    const projectFixed = ([e, n, up]) => toScreen([e, n, up * exaggeration]);
    // While a replay plays, the block is split at the fault plane and the two pieces slide past each other along the slip
    // vector, half of the quakes' slip (enlarged, and the picture says so) each.
    const { motion, rock, slip } = model;
    const heading = model.arrows?.list ?? [];
    const rad = motion.strike * RAD;
    const alongU = [Math.sin(rad), Math.cos(rad)];
    const acrossU = [Math.cos(rad), -Math.sin(rad)];
    const progress = replay && replay.end > replay.start ? Math.max(0, Math.min(1, (replay.now - replay.start) / (replay.end - replay.start))) : 0;
    /** Km each quake adds to the slip drawn: enlarged a lot, and never too small to see. */
    // Small on purpose: the pieces must stay one block that shears a little, not drift apart.
    const drawnSlip = (mag) => Math.max(enlargedSlip(mag, SLIP_K_KM * 0.5), half * 0.006);
    const cutSurface = slip?.surface ?? null; // follows the drawn trace; the straight plane is the fallback
    // When the replay reaches its end the block comes back together and the arrows fade away.
    const finished = Boolean(replay) && replay.end > replay.start && replay.now >= replay.end;
    if (!finished) finishedAt = 0;
    else if (!finishedAt) finishedAt = nowMs;
    const arrowFade = finished ? Math.max(0, 1 - (nowMs - finishedAt) / 700) : 1;
    // Every fault that has a quake matched to it slips on its own: its own cut through the block, its own direction, its own
    // total. Each quake moves only the fault it most likely belongs to, along its own focal mechanism where it has one.
    const cuts = []; // { surface, offsets } for each fault slipping now
    if (!replay) [slipShown, slipAt] = [new Map(), 0];
    if (replay && !model.zone) {
      const faults = new Map(); // fault id -> { total, sum, jolt }
      for (const item of quakes) {
        const fault = model.cuts?.[item.slipCut];
        if (!fault || item.quake.depth > depth) continue;
        const entry = faults.get(item.slipCut) ?? { total: 0, sum: [0, 0, 0], fault, first: item.slipDir.hanging };
        faults.set(item.slipCut, entry);
        if (item.quake.time <= replay.now) {
          const amount = drawnSlip(item.quake.mag);
          entry.total += amount;
          item.slipDir.hanging.forEach((v, i) => { entry.sum[i] += v * amount; });
        }
      }
      // Each quake makes the pieces lurch and settle; with reduced motion they jump.
      const stamp = performance.now();
      const dt = slipAt ? Math.min(0.25, (stamp - slipAt) / 1000) : 1;
      slipAt = stamp;
      for (const [id, entry] of faults) {
        const way = entry.total > 0 ? entry.sum.map((v) => v / entry.total) : null;
        // The slip saturates smoothly toward a small share of the block, shared out when several faults slip at once.
        const cap = (half * SLIP_CAP) / Math.sqrt(Math.max(1, faults.size));
        const target = finished ? 0 : cap * Math.tanh(entry.total / cap);
        const shown = slipShown.get(id) ?? 0;
        const next = !model.rotate || (target < shown && !finished) ? target : shown + (target - shown) * (1 - Math.exp(-dt / 0.2));
        slipShown.set(id, next);
        if (Math.abs(target - next) > 1e-3 || arrowFade > 0 && finished) busy = true;
        // Each quake on the fault also jolts the two pieces along the slip, back and forth, settling within a second, so every
        // quake is seen as a movement of the ground, not just a change in where it ends up.
        let jolt = 0;
        if (model.rotate && !finished) {
          for (const item of quakes) {
            if (item.slipCut !== id || item.quake.depth > depth) continue;
            const age = ageOf(item.quake);
            if (age >= 1.2) continue;
            busy = true;
            jolt += half * 0.012 * shakeStrength(item.quake.mag) * Math.sin((2 * Math.PI * age) / 0.5) * Math.exp(-age / 0.3);
          }
        }
        const direction = way ?? entry.first;
        if (next + jolt !== 0) cuts.push({ surface: entry.fault.surface, offsets: pieceOffsets({ hanging: direction, footwall: direction.map((v) => -v) }, next + jolt) });
      }
    }
    const offsets = cuts.length ? cuts : null;
    const zoneKm = model.zone && replay ? ((half * 0.15) / model.zone.total) * progress : 0;
    const acrossOf = (e, n) => e * acrossU[0] + n * acrossU[1];
    const plus = (p, v) => [p[0] + v[0], p[1] + v[1], p[2] + v[2]];
    /** How far a point is carried: by its side of the fault plane, or by its slice of a boundary zone. */
    const moveOf = (p) => {
      if (model.zone && zoneKm > 0) {
        const a = acrossOf(p[0], p[1]);
        const j = model.zone.positions.filter((q) => q < a).length;
        const km = model.zone.slices[j] * zoneKm * model.zone.along;
        return km ? [alongU[0] * km, alongU[1] * km, 0] : null;
      }
      if (!offsets) return null;
      let move = null;
      for (const cut of offsets) {
        const side = surfaceDistance(cut.surface, p) >= 0 ? cut.offsets.hanging : cut.offsets.footwall;
        move = move ? plus(move, side) : side;
      }
      return move;
    };
    const project = (p) => {
      const move = moveOf(p);
      return projectFixed(move ? plus(p, move) : p);
    };
    /** A polygon as screen pieces: cut at the fault plane while the block is split, each piece carried with its side. */
    const screenPieces = (points) => {
      if (!offsets) return [points.map(project)];
      // Cut at each slipping fault in turn; every piece carries the moves of all the sides it is on.
      let pieces = [{ points, move: [0, 0, 0] }];
      for (const cut of offsets) {
        pieces = pieces.flatMap((piece) => {
          const parts = clipSurface(piece.points, cut.surface);
          return [
            ...parts.hanging.map((p) => ({ points: p, move: plus(piece.move, cut.offsets.hanging) })),
            ...parts.footwall.map((p) => ({ points: p, move: plus(piece.move, cut.offsets.footwall) })),
          ];
        });
      }
      return pieces.map(({ points: list, move }) => list.map((p) => projectFixed(plus(p, move))));
    };
    /** A line as screen pieces, cut where it crosses the fault plane. */
    const screenLines = (a, b) => {
      if (!offsets) return [[project(a), project(b)]];
      let segments = [{ from: a, to: b, move: [0, 0, 0] }];
      for (const cut of offsets) {
        segments = segments.flatMap((seg) => clipLine(seg.from, seg.to, cut.surface).map((part) => ({
          from: part.from, to: part.to, move: plus(seg.move, part.side >= 0 ? cut.offsets.hanging : cut.offsets.footwall),
        })));
      }
      return segments.map(({ from, to, move }) => [projectFixed(plus(from, move)), projectFixed(plus(to, move))]);
    };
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
    // A cut block of earth: hard rock above, soft rock below, a thin strip of mantle at the bottom. The far sides and
    // the bottom are solid; the near sides stay open.
    const wallLabels = [];
    {
      const { boundary: hardTo, crustBase } = rock;
      const ground = (e, n) => (terrain ? (terrain.values[
        Math.round(((n + half) / (2 * half)) * (terrain.size - 1)) * terrain.size + Math.round(((e + half) / (2 * half)) * (terrain.size - 1))
      ] ?? 0) / 1000 : 0);
      const centre = project([0, 0, -depth / 2]).near;
      const flat = (points, color, alpha = 1) => {
        for (const screen of screenPieces(points)) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          path(screen, true);
          ctx.fill();
          // A hairline of the same colour hides the seams between neighbouring pieces.
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      };
      const edgeLine = (a, b, color, width = 1, dash = []) => screenLines(a, b).forEach((line) => stroke(line, color, width, dash));
      // When the block ends at the base of the crust there is no mantle to draw; the floor is the soft rock.
      const noMantle = depth <= crustBase + 0.01;
      if (camera.pitch > 0) flat(corners.map(([e, n]) => [e, n, -depth]), cssVar(noMantle ? '--rock-soft' : '--rock-mantle'));
      const walls = [];
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % 4];
        if (project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, -depth / 2]).near >= centre) return;
        const [pa, pb] = [project([a[0], a[1], 0]), project([b[0], b[1], 0])];
        walls.push({ a, b, width: Math.hypot(pa.x - pb.x, pa.y - pb.y), left: Math.min(pa.x, pb.x) });
      });
      const widest = Math.max(...walls.map((w) => w.width));
      for (const { a, b, width: wallWidth } of walls) {
        // The wall that faces us most squarely takes the front colours; the others the side colours.
        const side = wallWidth < widest * 0.999 ? '-side' : '';
        const [hard, soft, mantle] = ['--rock-hard', '--rock-soft', '--rock-mantle'].map((name) => cssVar(name + side));
        const edge = Array.from({ length: 21 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20]);
        const top = edge.map(([e, n]) => [e, n, ground(e, n)]);
        const at = (z) => [[b[0], b[1], z], [a[0], a[1], z]];
        flat([...top, ...at(-hardTo)], hard);
        flat([[a[0], a[1], -hardTo], [b[0], b[1], -hardTo], ...at(-crustBase)], soft);
        edgeLine([a[0], a[1], -hardTo], [b[0], b[1], -hardTo], ink, 2);
        if (!noMantle) flat([[a[0], a[1], -crustBase], [b[0], b[1], -crustBase], ...at(-depth)], mantle);
        edgeLine([a[0], a[1], -crustBase], [b[0], b[1], -crustBase], cssVar('--crust-base'), 1.5);
        wallLabels.push({ a, b, left: Math.min(project([a[0], a[1], 0]).x, project([b[0], b[1], 0]).x), ground: ground(a[0], a[1]), width: wallWidth });
      }
      model.wallLabels = wallLabels;
      corners.forEach(([e, n], i) => {
        const [e2, n2] = corners[(i + 1) % 4];
        edgeLine([e, n, -depth], [e2, n2, -depth], muted, 1);
      });
    }
    for (const [e, n] of corners) stroke([project([e, n, 0]), project([e, n, -depth])], muted, 1, [3, 4]);

    const items = []; // everything else, sorted by nearness
    const add = (near, paint) => items.push({ near, paint });
    const face = (points, color, alpha, edge, fixed = false) => {
      for (const screen of fixed ? [points.map(projectFixed)] : screenPieces(points)) {
        add(screen.reduce((sum, p) => sum + p.near, 0) / screen.length, () => {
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
      }
    };
    const segment = (a, b, color, lineWidth, dash, alpha = 1, fixed = false) => {
      for (const screen of fixed ? [[projectFixed(a), projectFixed(b)]] : screenLines(a, b)) {
        add((screen[0].near + screen[1].near) / 2 + 0.05, () => {
          ctx.globalAlpha = alpha;
          stroke(screen, color, lineWidth, dash);
          ctx.globalAlpha = 1;
        });
      }
    };

    /**
     * A ground square painted from the satellite picture. The picture is a pattern stretched to the square's corners on
     * screen (no clipping, which is slow), and the square is grown a little so no seams show between neighbours.
     */
    let patterns = null; // one pattern per picture, made once for each drawing
    const opacity = Math.max(0.2, Math.min(1, model.satelliteOpacity ?? 1));
    const photo = (quad, uvs, imagery) => {
      if (patterns?.imagery !== imagery) patterns = { imagery, fill: ctx.createPattern(imagery.canvas, 'repeat') };
      for (const screen of screenPieces(quad)) {
        const corners2 = quad.map(project);
        add(screen.reduce((sum, p) => sum + p.near, 0) / screen.length, () => {
          const [[u0, v0], [u1, v1], , [u3, v3]] = uvs;
          const [p0, p1, , p3] = corners2;
          // Where the picture's x and y directions go on screen, from three corners of the square.
          const ax = u1 - u0; const ay = v1 - v0; const bx = u3 - u0; const by = v3 - v0;
          const det = ax * by - ay * bx;
          if (Math.abs(det) < 1e-9) return;
          const [dx1, dy1, dx3, dy3] = [p1.x - p0.x, p1.y - p0.y, p3.x - p0.x, p3.y - p0.y];
          const a = (dx1 * by - dx3 * ay) / det;
          const b = (dy1 * by - dy3 * ay) / det;
          const c = (dx3 * ax - dx1 * bx) / det;
          const d = (dy3 * ax - dy1 * bx) / det;
          const cx = screen.reduce((sum, p) => sum + p.x, 0) / screen.length;
          const cy = screen.reduce((sum, p) => sum + p.y, 0) / screen.length;
          patterns.fill.setTransform(new DOMMatrix([a, b, c, d, p0.x - a * u0 - c * v0, p0.y - b * u0 - d * v0]));
          ctx.fillStyle = patterns.fill;
          // Slightly grown, so neighbours overlap and no seams show; less grown when see-through, as overlaps would show.
          const grow = opacity < 0.95 ? 1.02 : 1.07;
          path(screen.map((p) => ({ x: cx + (p.x - cx) * grow, y: cy + (p.y - cy) * grow })), true);
          ctx.globalAlpha = opacity;
          ctx.fill();
          ctx.globalAlpha = 1;
        });
      }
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
      const imagery = terrain.imagery;
      for (let row = 0; row < size - 1; row++) {
        for (let col = 0; col < size - 1; col++) {
          const quad = [[col, row], [col + 1, row], [col + 1, row + 1], [col, row + 1]].map(([c, r]) => [
            -half + c * step, -half + r * step, (values[r * size + c] ?? 0) / 1000,
          ]);
          const height_ = quad.reduce((s, p) => s + p[2], 0) / 4;
          // Light the slopes from the north-west so relief reads at any angle.
          const slope = (quad[0][2] + quad[3][2] - quad[1][2] - quad[2][2]) / 2 + (quad[0][2] + quad[1][2] - quad[2][2] - quad[3][2]) / 2;
          const shade = model.zone
            ? shades[model.zone.positions.filter((p) => p < acrossOf((quad[0][0] + quad[2][0]) / 2, (quad[0][1] + quad[2][1]) / 2)).length % 2]
            : shades[plates[row * size + col] ? 1 : 0];
          if (imagery) {
            // The picture shows land and water itself. Plates are still named and outlined on top. Seen through, it lies on the usual ground colour.
            if (opacity < 0.95) face(quad, shade, 0.5, false);
            photo(quad, [[col, row], [col + 1, row], [col + 1, row + 1], [col, row + 1]].map(([c, r]) => imagery.pixel(terrain.points[r * size + c].lat, terrain.points[r * size + c].lon)), imagery);
          } else {
            face(quad, shade, 0.5, false);
          }
          anchor(quad[0]);
          if (Math.abs(slope) > 0.02) face(quad, slope > 0 ? '#000' : '#fff', Math.min(0.22, Math.abs(slope) * exaggeration * (imagery ? 0.1 : 0.12)), false);
          if (height_ < 0 && !imagery) face(quad.map(([e, n]) => [e, n, 0]), cssVar('--water'), 0.35, false);
        }
      }
    }

    // Faults. The one chosen is a blue plane; the nearest two are violet; the rest are faint lines to click.
    const faultFill = cssVar('--fault-fill');
    const hairline = cssVar('--fault-hairline');
    /**
     * A fault plane in three parts along its dip: the locked part (solid), the sliding part below it fading out by the
     * base of the crust, and, if the fault is blind, a dashed line up to the surface. It never ends abruptly.
     */
    const drawPlane = ({ top, bottom, deep, surface, known, parts }, { color, alpha, edge, fixed = false }) => {
      const strips = 8;
      const mix = (k, t) => bottom[k].map((v, d) => v + (deep[k][d] - v) * t);
      for (let i = 1; i < top.length; i++) {
        face([top[i - 1], top[i], bottom[i], bottom[i - 1]], color, alpha, false, fixed);
        segment(bottom[i - 1], bottom[i], color, edge, known ? [] : [7, 5], 0.9, fixed);
        for (let k = 0; k < strips; k++) {
          face([mix(i - 1, k / strips), mix(i, k / strips), mix(i, (k + 1) / strips), mix(i - 1, (k + 1) / strips)], color, alpha * 0.9 * (1 - (k + 0.5) / strips), false, fixed);
        }
      }
      for (const i of [0, top.length - 1]) {
        segment(top[i], bottom[i], color, edge, known ? [] : [7, 5], 0.9, fixed);
        segment(bottom[i], deep[i], hairline, 0.75, [], 0.6, fixed);
      }
      // A blind fault stops short of the ground: a dashed line carries it up to where its trace is mapped.
      if (parts?.blind) for (const i of [0, top.length >> 1, top.length - 1]) segment(surface[i], top[i], color, edge * 0.7, [4, 5], 0.9, fixed);
    };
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
      drawPlane(other.plane, { color: faultFill, alpha: other.focus ? 0.55 : 0.32, edge: other.focus ? 3 : 1.4 });
      for (let i = 1; i < other.plane.top.length; i++) faultLines.push({ line: [project(other.plane.bottom[i - 1]), project(other.plane.bottom[i])], other });
    }
    // A plate boundary zone: the main faults, each as thick as it is fast.
    for (const fault of model.zone?.faults ?? []) {
      for (const run of fault.runs) {
        for (let i = 1; i < run.length; i++) {
          const [a, b] = [run[i - 1], run[i]];
          segment([a[0], a[1], heightAt(...a) + 0.1], [b[0], b[1], heightAt(...b) + 0.1], faultColor, 1.5 + Math.min(7, fault.rate * 0.9), [], 1, true);
        }
      }
    }
    // Where two plates meet: a line on the ground and, when no plate dives here, a thin wall down through the block.
    for (const run of model.boundary ?? []) {
      for (let i = 1; i < run.length; i++) {
        const [a, b] = [run[i - 1], run[i]];
        const [top0, top1] = [[a[0], a[1], heightAt(...a) + 0.1], [b[0], b[1], heightAt(...b) + 0.1]];
        segment(top0, top1, boundaryColor, model.zone ? 1.5 : 4.5, [], model.zone ? 0.6 : 1);
        if (!model.slabSolid && !model.zone) face([top0, top1, [b[0], b[1], -depth], [a[0], a[1], -depth]], boundaryColor, 0.14, false);
      }
    }
    for (let i = 1; model.showFault && i < selectedTrace.length; i++) {
      const [a, b] = [selectedTrace[i - 1], selectedTrace[i]];
      const ends = [[a[0], a[1], heightAt(...a) + 0.1], [b[0], b[1], heightAt(...b) + 0.1]];
      // A thick line across the ground with a pale edge.
      segment(...ends, surface, 8, [], 0.75, true);
      segment(...ends, pickColor, 4.5, [], 1, true);
    }

    for (const [e, n] of selectedTrace) anchor([e, n, heightAt(e, n)]);
    if (plane) plane.bottom.forEach(anchor);

    // The chosen fault: the same three parts, drawn where it is; the block moves around it.
    if (model.showFault && plane) drawPlane(plane, { color: pickColor, alpha: 0.4, edge: 2, fixed: true });

    const arrowKm = half * 0.1;
    const hash = (v) => Math.abs(Math.sin(v * 12.9898 + 78.233) * 43758.5453) % 1;
    const clock = nowMs / 1000;
    const drawArrow = (origin, dir, color, { length = arrowKm, weight = 3, drift = false, fixed = false, alpha = 1, seedAt = origin, delay = 0, reach = 1.2, minPixels = 16 } = {}) => {
      const len = Math.hypot(...dir);
      if (!len) return;
      const unit = dir.map((v) => v / len);
      let phase = 0.5;
      let fade = 1;
      if (drift && model.rotate) {
        const seed = Math.abs(Math.sin(seedAt[0] * 12.9898 + seedAt[1] * 78.233)) % 1;
        // The reference: a 4.5 second drift, fading in over the first quarter and out over the last.
        phase = (((clock / 4.5 + seed - delay) % 1) + 1) % 1;
        fade = Math.min(1, phase / 0.25, (1 - phase) / 0.25);
      }
      const mid = origin.map((v, i) => v + unit[i] * length * reach * (phase - 0.5));
      const ends = [-1, 1].map((k) => mid.map((v, i) => v + (unit[i] * length * k) / 2));
      const to_ = fixed ? projectFixed : project;
      let [from, to] = ends.map(to_);
      const pixels = Math.hypot(to.x - from.x, to.y - from.y);
      if (pixels > 0 && pixels < minPixels) {
        const centre = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        const k = minPixels / pixels;
        from = { x: centre.x + (from.x - centre.x) * k, y: centre.y + (from.y - centre.y) * k };
        to = { x: centre.x + (to.x - centre.x) * k, y: centre.y + (to.y - centre.y) * k };
      }
      add(5e8, () => {
        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        ctx.globalAlpha = alpha * arrowFade * (drift ? 0.55 + 0.45 * fade : 1) * (drift ? fade : 1);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = weight;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(to.x, to.y);
        ctx.lineTo(to.x + Math.cos(angle + 2.6) * 8, to.y + Math.sin(angle + 2.6) * 8);
        ctx.lineTo(to.x + Math.cos(angle - 2.6) * 8, to.y + Math.sin(angle - 2.6) * 8);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      });
    };
    // Arrows appear only while a replay plays, and say why quakes happen. Deep in the soft rock the arrows (teal) drift
    // steadily the way each side slides. In the hard rock above (slate) they are held back by the stuck fault: far from it
    // the rock has moved on, next to it it has not, and each quake lets the rock beside the fault catch up.
    if (replay && arrowFade > 0 && model.level <= 1 && model.showFault && !model.zone && slip?.vector) {
      const { vector } = slip;
      const surfaceAt = (alongKm, depthKm, offKm, sign) => {
        if (cutSurface) {
          const { point, normal } = pointOnSurface(cutSurface, alongKm, depthKm);
          return point.map((v, i) => v + normal[i] * offKm * sign);
        }
        const sin = Math.max(0.05, Math.sin(slip.plane.dip * RAD));
        const onPlane = [0, 1, 2].map((i) => slip.plane.origin[i] + slip.plane.along[i] * alongKm + slip.plane.downDip[i] * (depthKm / sin));
        return [0, 1, 2].map((i) => onPlane[i] + slip.plane.normal[i] * offKm * sign);
      };
      const lag = (distance) => Math.max(0, Math.min(1, (2 / Math.PI) * Math.atan(distance / Math.max(3, rock.boundary))));
      // Every quake so far lets the hard rock beside the fault catch up a little, and each one gives all the hard rock a
      // jerk along its way that dies away within a second.
      let released = 0;
      let jerk = 0;
      for (const item of quakes) {
        if (item.quake.time > replay.now || item.quake.depth > depth) continue;
        const strength = shakeStrength(item.quake.mag);
        released += strength * 0.12;
        const age = ageOf(item.quake);
        if (age < 1.2) {
          busy = true;
          jerk += strength * Math.exp(-age / 0.35) * (1 + Math.sin(age * 14) * 0.3);
        }
      }
      const release = Math.min(1, released);
      const inside = (p) => Math.abs(p[0]) <= half * 0.92 && Math.abs(p[1]) <= half * 0.92 && -p[2] > 0.5 && -p[2] < depth - 0.5;
      const teal = cssVar('--arrow-soft');
      const slate = cssVar('--arrow-hard');
      const spread = Math.min(slip.extent, half * 1.6);
      const softZ = rock.boundary + (Math.min(depth, rock.crustBase) - rock.boundary) * 0.5;
      for (const [side, sign] of [['hanging', 1], ['footwall', -1]]) {
        for (const distance of [0.25, 0.5]) {
          [-0.35, 0, 0.35].forEach((along, i) => {
            const p = surfaceAt(along * spread, softZ, half * distance, sign);
            if (inside(p)) drawArrow(p, vector[side], teal, { drift: true, weight: 2, delay: i * 0.2 + distance, reach: 0.5, seedAt: p });
          });
        }
        for (const distance of [0.12, 0.3, 0.5]) {
          const w = lag(half * distance);
          for (const z of [rock.boundary * 0.3, rock.boundary * 0.65]) {
            for (const along of [-0.3, 0.3]) {
              // Each arrow is held back by its own amount: more near the fault and near the surface, and differently each.
              const own = 0.55 + 0.9 * hash(along * 7 + distance * 13 + z * 0.37 + sign);
              const held = Math.max(0, 1 - w * own - (z > rock.boundary * 0.5 ? 0.1 : 0));
              const moved = Math.min(1.2, w * own + held * release);
              const spot = surfaceAt((along + (hash(z + distance * 5 + sign) - 0.5) * 0.25) * spread, z, half * distance, sign);
              const unit = vector[side].map((v) => v / (Math.hypot(...vector[side]) || 1));
              // Quakes jerk the arrows forward; the ones held back near the fault jump most.
              const push = arrowKm * (0.9 * moved + 0.9 * jerk * (0.4 + held));
              const shifted = spot.map((v, k) => v + unit[k] * push);
              if (inside(spot)) drawArrow(shifted, vector[side], slate, { alpha: Math.min(1, 0.4 + 0.6 * Math.max(moved, 0.3 + 0.7 * Math.min(1, jerk))), length: arrowKm * (0.8 + 0.5 * own), weight: 1.6 + own });
            }
          }
        }
      }
    }
    // The box of the step before, dashed; clicking it zooms back in to that step.
    if (model.prev) {
      const { half: p, depth: pd } = model.prev;
      const rim = [[-p, -p], [p, -p], [p, p], [-p, p]];
      rim.forEach(([e, n], i) => {
        const [e2, n2] = rim[(i + 1) % 4];
        segment([e, n, 0], [e2, n2, 0], ink, 1.5, [6, 5], 0.75, true);
        segment([e, n, 0], [e, n, -pd], ink, 1, [4, 6], 0.4, true);
        outline.push([projectFixed([e, n, 0]), projectFixed([e2, n2, 0])]);
      });
    }

    const colors = depthColors();
    const dots = []; // earthquakes are painted last, on top of the ground, faults and plates
    const labels = [];
    let shown = 0;
    let onPlane = 0;
    // A plate sinking underground: a solid slab, one colour, clipped to the block.
    if (model.slabSolid) {
      const shade = { top: cssVar('--slab-top'), bottom: cssVar('--slab-bottom'), side: cssVar('--slab-side'), cap: cssVar('--slab-cap') };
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
      const at = projectFixed([item.east, item.north, -quake.depth]);
      const radius = quakeRadius(quake.mag) * (model.simple ? 1.4 : 1);
      const age = replay ? replay.now - quake.time : 0;
      // Fading dots stay clearly visible: never below 60%, with a pale halo and a crisp outline.
      const alpha = (replay ? Math.max(0.6, fadeAlpha(age, replay.trail)) : 0.85) * (item.beyond && model.showFault ? 0.6 : 1);
      dots.push({ near: at.near, paint: () => {
        ctx.beginPath();
        ctx.arc(at.x, at.y, radius, 0, Math.PI * 2);
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = surface;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = colors[depthClass(quake.depth)];
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1;
        ctx.stroke();
      } });
      if (quake.mag > LABEL_ABOVE) labels.push({ quake, at, radius, alpha: replay ? labelAlpha(age, replay.trail) : 1 });
      targets.push({ ...at, radius, item, point: [item.east, item.north, -quake.depth * exaggeration] });
    }

    items.sort((a, b) => a.near - b.near).forEach((item) => item.paint());
    dots.sort((a, b) => a.near - b.near).forEach((dot) => dot.paint());
    // Three ripples spread from the hypocentre of each quake as it strikes.
    if (replay && model.rotate) {
      for (const { quake, east, north } of quakes) {
        const age = ageOf(quake);
        if (age >= RIPPLE_SECONDS + 0.4 || quake.depth > depth || quake.mag < 2.5) continue;
        busy = true;
        const at = projectFixed([east, north, -quake.depth]);
        for (const { scale, opacity } of ripplesAt(age)) {
          ctx.beginPath();
          ctx.arc(at.x, at.y, quakeRadius(quake.mag) * scale, 0, Math.PI * 2);
          ctx.strokeStyle = cssVar('--accent');
          ctx.globalAlpha = opacity;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }
    // The newest quake in a replay wears a pulsing ring, as on the map.
    if (replay) {
      let newest = null;
      for (const item of quakes) {
        if (item.quake.depth <= depth && item.quake.time <= replay.now && (!newest || item.quake.time > newest.quake.time)) newest = item;
      }
      if (newest && replay.now - newest.quake.time < replay.trail) {
        const at = projectFixed([newest.east, newest.north, -newest.quake.depth]);
        const pulse = (nowMs % 1200) / 1200;
        ctx.beginPath();
        ctx.arc(at.x, at.y, quakeRadius(newest.quake.mag) + 3 + pulse * 7, 0, Math.PI * 2);
        ctx.strokeStyle = cssVar('--accent');
        ctx.globalAlpha = 1 - pulse;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    // The earthquake the view was opened on keeps a steady ring, so it is easy to find among the others.
    const chosen = model.focusId && quakes.find((item) => item.quake.id === model.focusId && item.quake.depth <= depth);
    if (chosen && !(replay && chosen.quake.time > replay.now)) {
      const at = projectFixed([chosen.east, chosen.north, -chosen.quake.depth]);
      const r = quakeRadius(chosen.quake.mag) * (model.simple ? 1.4 : 1) + 5;
      ctx.beginPath();
      ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = cssVar('--accent');
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // The marker for the chosen fault stays visible at every zoom step.
    if (model.showFault && selectedTrace.length && model.level > 0) {
      const [me, mn] = selectedTrace[Math.floor(selectedTrace.length / 2)];
      const at = projectFixed([me, mn, heightAt(me, mn) + 0.1]);
      ctx.beginPath();
      ctx.arc(at.x, at.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = pickColor;
      ctx.fill();
      ctx.strokeStyle = surface;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // Names of the layers sit inside them, at the top left of the left-most wall, with no leader lines.
    {
      const wall = [...(model.wallLabels ?? [])].sort((p, q) => p.left - q.left)[0];
      if (wall) {
        const corner = Math.abs(project([wall.a[0], wall.a[1], 0]).x - wall.left) < 1 ? wall.a : wall.b;
        let lastY = -Infinity;
        const text = (value, z, dy) => {
          const p = project([corner[0], corner[1], z]);
          ctx.font = '600 11px "Inter Variable", system-ui, sans-serif';
          // The layers are thin in a deep block: skip a name that would land on the one above it.
          if (wall.width < ctx.measureText(value).width + 16 || p.y + dy < lastY + 13) return;
          lastY = p.y + dy;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = ink;
          ctx.globalAlpha = 0.85;
          ctx.fillText(value, p.x + 6, p.y + dy);
          ctx.globalAlpha = 1;
        };
        text('Hard rock', wall.ground, 11);
        text('Soft rock', -(rock.boundary + Math.min(rock.boundary * 0.6, Math.max(1.5, rock.crustBase * 0.08))), 11);
        text(model.simple ? 'Base of crust' : 'Base of crust (approximate)', -rock.crustBase, -9);
      }
    }

    for (const { quake, at, radius, alpha } of labels) {
      ctx.globalAlpha = alpha;
      label(`M ${magText(quake.mag)}`, at.x, at.y - radius - 8, { bold: true });
    }
    ctx.globalAlpha = 1;

    ctx.restore();
    // Compass points around the surface, and the depth scale.
    const reach = half * 1.12;
    for (const [name, e, n] of [['N', 0, reach], ['E', reach, 0], ['S', 0, -reach], ['W', -reach, 0]]) {
      const p = projectFixed([e, n, 0]);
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
    if (model.arrows && width > 520 && !model.zone) label(`${model.arrows.dives ? 'Arrows: the plates push together, one diving beneath the other, ' : `Arrows: the plates ${caption[model.arrows.kind]} `}${model.simple ? speedText(model.arrows.speed, model.unit) : `about ${Math.round(model.arrows.speed)} mm a year`}`, width / 2, height - 28, { color: muted });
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
      label(model.zone && name === model.zone.heldName ? `${name} Plate (held still)` : `${name} Plate`, p.x, y, { bold: true });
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
    const status = terrain === undefined ? ' · loading terrain…' : terrain === null ? ' · terrain unavailable' : terrain.imagery ? ' · Imagery © Esri, Maxar, Earthstar Geographics' : '';
    const help = window.matchMedia('(pointer: coarse)').matches
      ? (tool === 'rotate' ? 'Drag: rotate · Two fingers: move, zoom' : 'Drag: move · Pinch: zoom')
      : tool === 'rotate'
      ? 'Drag: rotate · Right-drag: move · Scroll: zoom · Double-click: centre here'
      : 'Drag or scroll: move · Shift-drag: rotate · Pinch or + −: zoom';
    ctx.font = FONT;
    const helpFits = ctx.measureText(help).width < width - 12;
    if ((height > 300 && helpFits) || status) label(`${help}${exaggeration > 1 ? ` · heights ×${exaggeration}` : ''}${status}`, width / 2, height - 12, { color: muted });
    if (busy && !redrawing) {
      redrawing = true;
      requestAnimationFrame(() => {
        redrawing = false;
        draw();
      });
    }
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
  // The centre button sits right beside Rotate and Move; the zoom buttons wrap to the next row if space is short.
  const views = group();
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
  /** True when a point is within reach pixels of the dashed box of the step before. */
  const outlineHit = (mx, my, reach) => outline.some(([a, b]) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((mx - a.x) * dx + (my - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(a.x + t * dx - mx, a.y + t * dy - my) <= reach;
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
    // The dashed box of the step before zooms back in to it.
    if (model.prev && !faultAt(mx, my, 6) && outlineHit(mx, my, event.pointerType === 'touch' ? 12 : 6)) return onStep(-1);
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
    const rim = !best && !fault && model.prev && outlineHit(mx, my, 6);
    canvas.style.cursor = rim ? 'pointer' : '';
    tooltip.hidden = !best && !fault && !rim;
    if (rim) {
      tooltip.replaceChildren(el('strong', null, `Zoom in to the ${model.prev.name} step`));
    } else if (fault) {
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
      else if (best.item.beyond) tooltip.append(el('div', 'muted', 'Past the end of the chosen stretch of fault'));
    } else return;
    tooltip.style.left = `${Math.max(0, mx + 14 + tooltip.offsetWidth > box.width ? mx - 14 - tooltip.offsetWidth : mx + 14)}px`;
    tooltip.style.top = `${Math.max(0, Math.min(my - 10, box.height - tooltip.offsetHeight))}px`;
  });
  canvas.addEventListener('pointerleave', () => (tooltip.hidden = true));

  new ResizeObserver(draw).observe(container);
  onThemeChange(draw);

  return {
    render(next, { fresh = false, reframe = false, ratio = 1 } = {}) {
      model = next;
      tooltip.hidden = true;
      if (fresh) {
        stopGlide();
        camera = { ...HOME };
        focusLatest = model.level === 0 && window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)').matches;
      } else if (reframe) {
        // A bigger or smaller block: keep the angle, start from its middle at the size the old block had, and ease to its own.
        stopGlide();
        const target = { ...camera, pivot: [0, 0, (-model.depth * model.exaggeration) / 2], x: 0, y: 0, zoom: 1 };
        camera = { ...target, zoom: ratio };
        draw();
        return glide(target);
      }
      draw();
    },
    setReplay(next) {
      replay = next;
      draw();
    },
  };
}
