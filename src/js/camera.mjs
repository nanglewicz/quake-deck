// Orbit camera for the 3D block (orthographic). Points are [east, north, up] in km, with the
// vertical exaggeration already applied. The pivot is the point the view turns around; x and y
// are how far it sits from the middle of the screen, in pixels.
const RAD = Math.PI / 180;
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 30;

/** Screen-right and screen-up directions, and the direction toward the viewer. */
export function basis({ yaw, pitch }) {
  const [cos, sin] = [Math.cos(yaw * RAD), Math.sin(yaw * RAD)];
  const [cosP, sinP] = [Math.cos(pitch * RAD), Math.sin(pitch * RAD)];
  return {
    right: [cos, -sin, 0],
    up: [sin * sinP, cos * sinP, cosP],
    near: [-sin * cosP, -cos * cosP, sinP],
  };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Returns point => screen position, for a view of the given size and pixels per km. */
export function projector(camera, width, height, scale) {
  const { right, up, near } = basis(camera);
  return (point) => {
    const d = [point[0] - camera.pivot[0], point[1] - camera.pivot[1], point[2] - camera.pivot[2]];
    return {
      x: width / 2 + camera.x + scale * dot(right, d),
      y: height / 2 + camera.y - scale * dot(up, d),
      near: dot(near, d),
    };
  };
}

/**
 * Moves the pivot to whatever is at the middle of the screen, without changing the picture,
 * so that turning the view after moving it spins around what you are looking at.
 */
export function recenter(camera, scale) {
  const { right, up } = basis(camera);
  const pivot = camera.pivot.map((v, i) => v - (right[i] * camera.x) / scale + (up[i] * camera.y) / scale);
  return { ...camera, pivot, x: 0, y: 0 };
}

/** Makes a point the pivot, without changing the picture. */
export function pivotOn(camera, point, scale) {
  const at = projector(camera, 0, 0, scale)(point);
  return { ...camera, pivot: [...point], x: at.x, y: at.y };
}

/** Zooms while keeping what is under the cursor in place. dx and dy are from the screen middle. */
export function zoomAt(camera, factor, dx = 0, dy = 0) {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  const change = zoom / camera.zoom;
  return { ...camera, zoom, x: dx - (dx - camera.x) * change, y: dy - (dy - camera.y) * change };
}

export const pan = (camera, dx, dy) => ({ ...camera, x: camera.x + dx, y: camera.y + dy });

export const orbit = (camera, yaw, pitch) => ({
  ...camera,
  yaw: (((camera.yaw + yaw) % 360) + 360) % 360,
  // From straight up (looking from below) to straight down; never upside down.
  pitch: Math.min(90, Math.max(-90, camera.pitch + pitch)),
});

/** A camera part way between two, turning the short way round. t runs from 0 to 1. */
export function between(a, b, t) {
  const mix = (from, to) => from + (to - from) * t;
  const turn = ((((b.yaw - a.yaw) % 360) + 540) % 360) - 180;
  return {
    yaw: (((a.yaw + turn * t) % 360) + 360) % 360,
    pitch: mix(a.pitch, b.pitch),
    zoom: mix(a.zoom, b.zoom),
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    pivot: a.pivot.map((v, i) => mix(v, b.pivot[i])),
  };
}
