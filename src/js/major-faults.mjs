// Well-known fault systems, each assembled from segments of the fault dataset. Many plate
// boundaries are unnamed there, so some are picked out by source, type and location.
import { makeSection, nearestFault, lonDelta } from './section-core.mjs';

/** The segment's own name or its fault system name matches. */
const named = (pattern) => (f) => [f.properties.name, f.properties.fs_name].some((v) => pattern.test(v ?? ''));

/** Most of the trace lies inside one of the boxes [west, south, east, north]. */
const inside = (feature, boxes) => {
  const points = feature.geometry.coordinates;
  const within = points.filter(([x, y]) => boxes.some(([w, s, e, n]) => x >= w && x <= e && y >= s && y <= n));
  return within.length > points.length / 2;
};

const boundary = (catalog, ...boxes) => (f) =>
  f.properties.slip_type === 'Subduction_Thrust' && f.properties.catalog_name === catalog && inside(f, boxes);

/** Segments of the given source that run along a rough path (within 30 km). */
const along = (catalog, slip, path) => {
  const guide = [{ properties: {}, geometry: { coordinates: path } }];
  const lats = path.map((p) => p[1]);
  const lons = path.map((p) => p[0]);
  const box = [Math.min(...lons) - 1, Math.min(...lats) - 1, Math.max(...lons) + 1, Math.max(...lats) + 1];
  return (f) => {
    if (f.properties.catalog_name !== catalog || !slip.test(f.properties.slip_type ?? '') || !inside(f, [box])) return false;
    const points = f.geometry.coordinates;
    const close = points.filter(([lon, lat]) => nearestFault({ lat, lon }, guide, 30));
    return close.length > points.length * 0.7;
  };
};

export const MAJOR_FAULTS = [
  {
    region: 'North America',
    faults: [
      { id: 'san-andreas', name: 'San Andreas Fault', match: named(/^San Andreas \(/) },
      { id: 'cascadia', name: 'Cascadia Subduction Zone', match: boundary('Bird 2003', [-131, 39.5, -122, 51.5]) },
      { id: 'aleutian', name: 'Aleutian Subduction Zone', match: boundary('Bird 2003', [-180, 48, -145, 61], [165, 48, 180, 61]) },
      { id: 'denali', name: 'Denali Fault', match: named(/^Denali fault$/) },
      { id: 'fairweather', name: 'Fairweather Fault', match: named(/^Fairweather/i) },
      { id: 'wasatch', name: 'Wasatch Fault', match: named(/^Wasatch fault/) },
    ],
  },
  {
    region: 'Latin America and Caribbean',
    faults: [
      { id: 'middle-america', name: 'Middle America Trench', match: named(/^Middle America Trench/) },
      { id: 'motagua', name: 'Motagua Fault Zone', match: named(/^Motagua/) },
      { id: 'enriquillo', name: 'Enriquillo–Plantain Garden Fault', match: named(/^Enriquillo/) },
      { id: 'peru-chile', name: 'Peru–Chile Trench', match: boundary('Active Tectonics of the Andes', [-84, -57, -63, -4]) },
    ],
  },
  {
    region: 'Europe and Middle East',
    faults: [
      {
        id: 'north-anatolian', name: 'North Anatolian Fault',
        match: along('EMME', /Dextral/, [[26, 40.3], [27.5, 40.75], [29, 40.72], [30.4, 40.72], [32, 40.75], [33.5, 41.05], [35, 41], [36.5, 40.6], [38, 40.2], [39.5, 39.75], [41, 39.3]]),
      },
      {
        id: 'east-anatolian', name: 'East Anatolian Fault',
        match: along('EMME', /Sinistral/, [[36.2, 36.4], [36.7, 37.3], [37.8, 37.8], [39.2, 38.45], [40.5, 38.9], [41, 39.2]]),
      },
      {
        id: 'dead-sea', name: 'Dead Sea Transform',
        match: along('EMME', /Sinistral|Normal/, [[35, 28.5], [35.2, 30], [35.5, 31.5], [35.6, 33], [36, 34], [36.4, 35.5], [36.3, 36.5]]),
      },
    ],
  },
  {
    region: 'Asia',
    faults: [
      { id: 'himalaya', name: 'Himalayan Main Frontal Thrust', match: named(/^Main Frontal Thrust$/) },
      { id: 'altyn-tagh', name: 'Altyn Tagh Fault', match: named(/^Altyn Tagh/) },
      { id: 'kunlun', name: 'Kunlun Fault', match: named(/^Kunlun Fault/) },
      { id: 'haiyuan', name: 'Haiyuan Fault', match: named(/^Haiyuan/) },
      { id: 'sagaing', name: 'Sagaing Fault', match: along('EOS_SE_Asia', /Dextral/, [[95.9, 16.5], [96.1, 19], [96, 21.9], [95.9, 23.5], [96.4, 25.6]]) },
      {
        id: 'sumatra', name: 'Great Sumatran Fault',
        match: along('EOS_SE_Asia', /Dextral/, [[95.3, 5.6], [96.8, 4.3], [98.2, 2.8], [99.8, 0.8], [101, -1.2], [102.5, -3.2], [104.5, -5.7]]),
      },
      { id: 'sunda', name: 'Sunda Megathrust', match: (f) => /^EOS_AF110[1-7]$/.test(f.properties.catalog_id ?? '') },
      { id: 'japan-kuril', name: 'Japan and Kuril–Kamchatka Trenches', match: boundary('Bird 2003', [138, 33.5, 165, 57]) },
      { id: 'nankai', name: 'Nankai Trough', match: boundary('Bird 2003', [130, 29, 139, 35.5]) },
      { id: 'mariana', name: 'Izu–Bonin–Mariana Trench', match: boundary('Bird 2003', [139, 10, 149, 33]) },
    ],
  },
  {
    region: 'New Zealand and Pacific',
    faults: [
      { id: 'alpine', name: 'Alpine Fault', match: named(/^Alpine (Caswell|Jacksons|Kaniere|Milford|Resolution|Springs)/) },
      { id: 'hikurangi', name: 'Hikurangi Subduction Zone', match: named(/^Hikurangi/) },
      { id: 'tonga-kermadec', name: 'Tonga–Kermadec Trench', match: boundary('Bird 2003', [-180, -38, -171, -14], [175, -38, 180, -14]) },
    ],
  },
];

export function findMajorFault(id) {
  return MAJOR_FAULTS.flatMap((group) => group.faults).find((f) => f.id === id) ?? null;
}

/** Gives unnamed segments of a major fault system that system's name. */
export function nameSegments(features) {
  const systems = MAJOR_FAULTS.flatMap((group) => group.faults);
  for (const feature of features) {
    if (feature.properties.name) continue;
    const system = systems.find((entry) => entry.match(feature));
    if (system) feature.properties.name = system.name;
  }
}

/**
 * The rectangle to request from USGS: the traces plus a margin. Longitudes stay continuous
 * around a reference point, so systems crossing the date line give one box.
 */
export function searchBox(features, marginKm) {
  const reference = features[0].geometry.coordinates[0][0];
  let [south, north, west, east] = [90, -90, Infinity, -Infinity];
  for (const feature of features) {
    for (const [lon, lat] of feature.geometry.coordinates) {
      const x = reference + lonDelta(lon, reference);
      [south, north, west, east] = [Math.min(south, lat), Math.max(north, lat), Math.min(west, x), Math.max(east, x)];
    }
  }
  const middle = (west + east) / 2;
  // Keep the middle within -180..180, which keeps both edges within what USGS accepts.
  const shift = lonDelta(middle, 0) - middle;
  const latMargin = marginKm / 110.57;
  const widest = Math.min(85, Math.max(Math.abs(south), Math.abs(north)) + latMargin);
  const lonMargin = makeSection({ lat: widest, lon: 0 }, { lat: widest, lon: 1 }).length;
  const pad = marginKm / lonMargin;
  const round = (v) => +v.toFixed(3);
  return {
    minlatitude: round(Math.max(-90, south - latMargin)),
    maxlatitude: round(Math.min(90, north + latMargin)),
    minlongitude: round(west + shift - pad),
    maxlongitude: round(east + shift + pad),
    reference: round(middle + shift),
  };
}
