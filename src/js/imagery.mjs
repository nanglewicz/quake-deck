// Map tiles joined into one image, for satellite pictures and for elevation.
const TILE = 256;
const RAD = Math.PI / 180;

const worldPixel = (lat, lon, zoom) => {
  const size = TILE * 2 ** zoom;
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * RAD);
  return [((lon + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
};

const loadTile = (url, signal, cors) => new Promise((resolve) => {
  const image = new Image();
  if (cors) image.crossOrigin = 'anonymous';
  image.onload = () => resolve(image);
  image.onerror = () => resolve(null);
  signal?.addEventListener('abort', () => { image.src = ''; resolve(null); }, { once: true });
  image.src = url;
});

/**
 * Tiles covering these { lat, lon } points, joined into one canvas. urlFor(zoom, x, y) names a tile. Resolves to
 * { canvas, pixel(lat, lon) -> [x, y], complete }, where complete says every tile arrived.
 */
export async function loadMosaic(points, urlFor, { maxZoom = 16, maxTiles = 25, signal, cors = false } = {}) {
  // Longitudes are measured from the first point, so a block across the date line stays in one piece.
  const base = points[0].lon;
  const unwrap = (lon) => base + ((((lon - base) % 360) + 540) % 360) - 180;
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => unwrap(p.lon));
  const box = { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };

  // The finest zoom that still needs only a few tiles.
  let zoom = maxZoom;
  let span;
  for (; zoom > 2; zoom--) {
    const [x0, y1] = worldPixel(box.south, box.west, zoom);
    const [x1, y0] = worldPixel(box.north, box.east, zoom);
    span = { x0: Math.floor(x0 / TILE), x1: Math.floor(x1 / TILE), y0: Math.floor(y0 / TILE), y1: Math.floor(y1 / TILE) };
    if ((span.x1 - span.x0 + 1) * (span.y1 - span.y0 + 1) <= maxTiles) break;
  }
  const count = 2 ** zoom;
  const canvas = document.createElement('canvas');
  canvas.width = (span.x1 - span.x0 + 1) * TILE;
  canvas.height = (span.y1 - span.y0 + 1) * TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: cors });
  let wanted = 0;
  let loaded = 0;
  const jobs = [];
  for (let ty = span.y0; ty <= span.y1; ty++) {
    for (let tx = span.x0; tx <= span.x1; tx++) {
      wanted++;
      if (ty < 0 || ty >= count) continue;
      const wrapped = ((tx % count) + count) % count;
      jobs.push(loadTile(urlFor(zoom, wrapped, ty), signal, cors).then((image) => {
        if (!image) return;
        ctx.drawImage(image, (tx - span.x0) * TILE, (ty - span.y0) * TILE);
        loaded++;
      }));
    }
  }
  await Promise.all(jobs);
  if (signal?.aborted || !loaded) return null;
  return {
    canvas,
    ctx,
    complete: loaded === wanted,
    pixel(lat, lon) {
      const [x, y] = worldPixel(lat, unwrap(lon), zoom);
      return [x - span.x0 * TILE, y - span.y0 * TILE];
    },
  };
}

const IMAGERY = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile';
/**
 * Satellite pictures of the ground under these points, or null when none could be loaded. A rough picture (few tiles)
 * is passed to onRough as soon as it arrives, while the sharp one is still loading; the sharp one is returned.
 */
export async function loadImagery(points, signal, onRough) {
  const url = (z, x, y) => `${IMAGERY}/${z}/${y}/${x}`;
  let sharp = null;
  const rough = loadMosaic(points, url, { maxZoom: 13, maxTiles: 4, signal }).then((m) => { if (m && !sharp) onRough?.(m); return m; });
  sharp = await loadMosaic(points, url, { maxZoom: 16, maxTiles: 16, signal }).catch(() => null);
  return sharp ?? (await rough.catch(() => null));
}

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
/**
 * Ground height and sea-floor depth, in metres, at each of the points, from AWS terrain tiles (a free source with
 * worldwide land and sea). Throws when the tiles could not all be loaded.
 */
export async function loadElevations(points, signal) {
  const mosaic = await loadMosaic(points, (z, x, y) => `${TERRAIN}/${z}/${x}/${y}.png`, { maxZoom: 12, maxTiles: 16, signal, cors: true });
  if (!mosaic?.complete) throw new Error('Terrain tiles unavailable');
  const { width, height } = mosaic.canvas;
  const data = mosaic.ctx.getImageData(0, 0, width, height).data;
  const at = (x, y) => {
    const i = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 4;
    return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
  };
  return points.map((p) => {
    // Blend the four pixels around the point.
    const [px, py] = mosaic.pixel(p.lat, p.lon);
    const [x, y] = [Math.floor(px - 0.5), Math.floor(py - 0.5)];
    const [fx, fy] = [px - 0.5 - x, py - 0.5 - y];
    return (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) + (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy;
  });
}
