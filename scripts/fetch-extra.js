// Downloads two optional extra datasets and slims them for the app. Failures only print a warning:
// the app works without them and simply leaves those layers out.
//  - USGS Slab2 depth contours of subducting plates (public domain), from ScienceBase.
//  - USGS Quaternary Fault and Fold Database: faults that moved recently (public domain).
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data');
const SLAB_PARENT = '5aa1b00ee4b0b1c392e86467';
const QFAULTS = 'https://earthquake.usgs.gov/arcgis/rest/services/haz/Qfaults/MapServer/21/query';

const get = async (url, as = 'json') => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.slice(0, 90)}`);
  return as === 'json' ? res.json() : res.text();
};

/** Drops points that sit closer than `gap` degrees to the last one kept, but always keeps the ends. */
function thin(points, gap) {
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out.at(-1);
    if (Math.hypot(points[i][0] - last[0], points[i][1] - last[1]) >= gap) out.push(points[i]);
  }
  if (points.length > 1) out.push(points.at(-1));
  return out;
}

const flat = (points) => points.flatMap(([lon, lat]) => [+lon.toFixed(2), +lat.toFixed(2)]);

/** Splits a line wherever it jumps across the date line, so it is not drawn across the whole map. */
function splitAtDateLine(points) {
  const parts = [[]];
  for (const p of points) {
    const last = parts.at(-1).at(-1);
    if (last && Math.abs(p[0] - last[0]) > 180) parts.push([]);
    parts.at(-1).push(p);
  }
  return parts.filter((part) => part.length > 1);
}

async function slabs() {
  const list = await get(`https://www.sciencebase.gov/catalog/items?parentId=${SLAB_PARENT}&max=60&format=json&fields=title,files`);
  const regions = [];
  const lines = [];
  for (const item of list.items) {
    const file = (item.files ?? []).find((f) => /_dep_.*contours\.in$/.test(f.name));
    if (!file) continue;
    const name = item.title.replace(/^.*Model,\s*/, '').replace(/\s+Region$/, '');
    const index = regions.push(name) - 1;
    // Lines of "longitude latitude depth", each group starting with a line like "> -40 contour -Z-40".
    let depth = null;
    let run = [];
    const finish = () => {
      if (depth !== null && run.length > 1) {
        for (const part of splitAtDateLine(thin(run, 0.04))) lines.push([index, depth, flat(part)]);
      }
      run = [];
    };
    for (const row of (await get(file.url, 'text')).split(/\r?\n/)) {
      if (row.startsWith('>')) {
        finish();
        depth = Math.abs(Number(row.split(/\s+/)[1]));
      } else if (row.trim()) {
        const [lon, lat] = row.trim().split(/\s+/).map(Number);
        // Longitudes come as 0 to 360.
        if (Number.isFinite(lon) && Number.isFinite(lat)) run.push([lon > 180 ? lon - 360 : lon, lat]);
      }
    }
    finish();
  }
  const out = path.join(DATA, 'slabs.json');
  fs.writeFileSync(out, JSON.stringify({ regions, lines }));
  console.log(`Wrote ${lines.length} plate depth contours for ${regions.length} regions (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
}

const AGES = { historic: 0, 'latest Quaternary': 1, 'late Quaternary': 2, 'Late Quaternary': 2, 'middle and late Quaternary': 2 };

async function qfaults() {
  const where = `age IN ('historic','latest Quaternary','late Quaternary','Late Quaternary','middle and late Quaternary')`;
  const faults = new Map();
  for (let offset = 0; ; offset += 2000) {
    const p = new URLSearchParams({
      where, outFields: 'fault_id,fault_name,section_name,age,slip_rate,slip_sense,fault_url',
      outSR: '4326', resultOffset: String(offset), resultRecordCount: '2000', orderByFields: 'OBJECTID', f: 'geojson',
    });
    const page = await get(`${QFAULTS}?${p}`);
    for (const f of page.features) {
      const a = f.properties;
      if (!f.geometry || !(a.age in AGES)) continue;
      const lines = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
      const key = `${a.fault_id}|${AGES[a.age]}`;
      let entry = faults.get(key);
      if (!entry) {
        entry = { n: a.fault_name || 'Unnamed fault', a: AGES[a.age], r: a.slip_rate || '', s: a.slip_sense || '', u: a.fault_url || '', g: [] };
        faults.set(key, entry);
      }
      for (const line of lines) if (line.length > 1) entry.g.push(flat(thin(line, 0.02)));
    }
    process.stdout.write(`\r  fault pages: ${offset / 2000 + 1}`);
    if (!page.properties?.exceededTransferLimit && page.features.length < 2000) break;
  }
  const out = path.join(DATA, 'qfaults.json');
  fs.writeFileSync(out, JSON.stringify([...faults.values()]));
  console.log(`\nWrote ${faults.size} recently active US faults (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
}

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  for (const [name, job] of [['plate depth data', slabs], ['recent US fault data', qfaults]]) {
    try {
      await job();
    } catch (err) {
      console.warn(`Skipped the ${name}: ${err.message}`);
    }
  }
})();
