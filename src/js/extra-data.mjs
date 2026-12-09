// The optional datasets (sinking plates, recently active U.S. faults), each read once on first use.
import { dataUrl } from './format.mjs';

const cache = {};

function load(name, file) {
  cache[name] ??= {
    value: null,
    request: fetch(dataUrl(file))
      .then((res) => {
        if (!res.ok) throw new Error(`The ${name} data is missing. Run "npm run faults" once, then restart.`);
        return res.json();
      })
      .then((json) => (cache[name].value = json))
      .catch((err) => {
        delete cache[name];
        throw err;
      }),
  };
  return cache[name].request;
}

export const loadSlabs = () => load('plate depth', 'slabs.json');
export const loadRecentFaults = () => load('recent fault', 'qfaults.json');
export const loadCrust = () => load('crust thickness', 'crust.json');
/** The crust thickness grid if it has already been read, otherwise null. */
export const crustIfLoaded = () => cache['crust thickness']?.value ?? null;
/** The plate depth data if it has already been read, otherwise null. */
export const slabsIfLoaded = () => cache['plate depth']?.value ?? null;
