// Assembles the website in dist-web/ from the same files the desktop app uses.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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

// The offline helper lists every file, and changes with them, so each release replaces the saved copy.
const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(path.relative(out, full).split(path.sep).join('/'));
  }
})(out);
const listed = files.filter((f) => !['sw.js', '.nojekyll'].includes(f) && !f.startsWith('data/')).sort();
const hash = crypto.createHash('sha256');
for (const f of listed) hash.update(f).update(fs.readFileSync(path.join(out, f)));
const sw = path.join(out, 'sw.js');
fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace('__BUILD__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(['./', ...listed])));
console.log(`Website written to ${out}`);
