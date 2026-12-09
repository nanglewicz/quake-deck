// Downloads the GEM Global Active Faults dataset (CC BY-SA 4.0) and slims it for the app.
// Every recorded attribute is kept; empty ones are dropped.
const fs = require('node:fs');
const path = require('node:path');

const URL_ =
  'https://raw.githubusercontent.com/GEMScienceTools/gem-global-active-faults/master/geojson/gem_active_faults_harmonized.geojson';
const OUT = path.join(__dirname, '..', 'data', 'faults.geojson');
// Plate outlines from Bird (2003), PB2002, converted by Hugo Ahlenius (ODC-By).
const PLATES_URL = 'https://raw.githubusercontent.com/fraxen/tectonicplates/master/GeoJSON/PB2002_plates.json';
const PLATES_OUT = path.join(__dirname, '..', 'data', 'plates.geojson');
// Relative plate velocity along each short step of the plate boundaries, from the same model.
const STEPS_URL = 'https://raw.githubusercontent.com/fraxen/tectonicplates/master/GeoJSON/PB2002_steps.json';
const MOTION_OUT = path.join(__dirname, '..', 'data', 'motion.json');

// ~100 m precision is plenty for an overlay.
const round = (c) => (typeof c[0] === 'number' ? [+c[0].toFixed(3), +c[1].toFixed(3)] : c.map(round));

// Empty values appear as null, "" or "(,,)".
const recorded = ([, v]) => v !== null && v !== undefined && !/^\(?[,\s]*\)?$/.test(String(v));

async function main() {
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const source = await res.json();
  const features = source.features
    .filter((f) => f.geometry)
    .map((f) => ({
      type: 'Feature',
      properties: Object.fromEntries(Object.entries(f.properties ?? {}).filter(recorded)),
      geometry: { type: f.geometry.type, coordinates: round(f.geometry.coordinates) },
    }));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ type: 'FeatureCollection', features }));
  console.log(`Wrote ${features.length} faults to ${OUT} (${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB)`);

  // Some catalogs use a rake convention 180 degrees from the rest (see RAKE_CORRECTIONS). Report how often each catalog's
  // rakes contradict its slip type, and warn if a corrected catalog no longer does: then the correction must go.
  const { rakeContradictions, rakeCorrectionWarnings } = await import('../src/js/quake-motion.mjs');
  const rates = rakeContradictions(features);
  for (const [name, { withRake, contradicting, rate }] of Object.entries(rates).sort((a, b) => b[1].rate - a[1].rate)) {
    if (contradicting) console.log(`  rake contradicts slip type: ${name}: ${contradicting} of ${withRake} (${Math.round(rate * 100)}%)`);
  }
  for (const warning of rakeCorrectionWarnings(rates)) console.warn(`WARNING: ${warning}`);

  const plates = await fetch(PLATES_URL);
  if (!plates.ok) throw new Error(`Plate download failed: HTTP ${plates.status}`);
  const outlines = await plates.json();
  fs.writeFileSync(PLATES_OUT, JSON.stringify(outlines));
  console.log(`Wrote ${outlines.features.length} plates to ${PLATES_OUT}`);

  const steps = await fetch(STEPS_URL);
  if (!steps.ok) throw new Error(`Plate motion download failed: HTTP ${steps.status}`);
  // [longitude, latitude, first plate, second plate, mm per year, azimuth of first relative to second]
  const motion = (await steps.json()).features.map(({ properties: p }) => [
    p.STARTLONG, p.STARTLAT, p.PLATEBOUND.slice(0, 2), p.PLATEBOUND.slice(-2), p.VELOCITYLE, p.VELOCITYAZ,
  ]);
  fs.writeFileSync(MOTION_OUT, JSON.stringify(motion));
  console.log(`Wrote ${motion.length} plate motion steps to ${MOTION_OUT}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
