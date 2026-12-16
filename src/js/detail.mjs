// The USGS record of one earthquake: its focal mechanism and how well its location is known.
import { QUERY_URL } from './core.mjs';
import { parseDetail } from './attribution.mjs';

/** Resolves to what parseDetail finds, or null when USGS has no such event or cannot be reached. */
export async function fetchDetail(id, signal) {
  try {
    const response = await fetch(`${QUERY_URL}?eventid=${encodeURIComponent(id)}&format=geojson`, { signal });
    if (!response.ok) return null;
    return parseDetail(await response.json());
  } catch {
    return null;
  }
}
