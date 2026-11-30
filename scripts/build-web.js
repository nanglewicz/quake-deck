// Assembles the website in dist-web/ from the same files the desktop app uses.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist-web');
const copy = (from, to) => fs.cpSync(path.join(root, from), path.join(out, to), { recursive: true });

for (const name of ['faults.geojson', 'plates.geojson', 'motion.json']) {
  if (!fs.existsSync(path.join(root, 'data', name))) throw new Error(`data/${name} is missing. Run "npm run faults" first.`);
}
fs.rmSync(out, { recursive: true, force: true });
copy('src', '.');
copy('data', 'data');
copy('node_modules/leaflet/dist', 'leaflet');
copy('node_modules/leaflet/LICENSE', 'leaflet/LICENSE');

// On the website everything sits beside index.html.
const index = path.join(out, 'index.html');
fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replaceAll('../leaflet/', 'leaflet/').replace('content="../data/"', 'content="data/"'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`Website written to ${out}`);
