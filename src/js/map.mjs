/* global L */
import { depthClass, quakeRadius as radiusFor } from './core.mjs';
import { cssVar, depthColors, dataUrl } from './format.mjs';
import { quakeCard } from './quake-card.mjs';
import { nameSegments } from './major-faults.mjs';
import { isDark, onThemeChange } from './theme.mjs';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas';

export function createMap(container, { onSelect, context }) {
  const map = L.map(container, { worldCopyJump: true, minZoom: 2, preferCanvas: true }).setView([20, 0], 2);
  map.createPane('faults').style.zIndex = 350;
  map.createPane('labels').style.zIndex = 360;
  map.getPane('labels').style.pointerEvents = 'none';

  const tiles = (name, options) =>
    L.tileLayer(`${ESRI}/${name}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, attribution: 'Basemap &copy; Esri', ...options });
  let base = [];
  function setBasemap() {
    base.forEach((layer) => layer.remove());
    const shade = isDark() ? 'Dark' : 'Light';
    base = [tiles(`World_${shade}_Gray_Base`), tiles(`World_${shade}_Gray_Reference`, { pane: 'labels' })];
    base.forEach((layer) => layer.addTo(map));
  }
  setBasemap();

  // Leaflet only watches the window, but panels and the filter bar also change the map size.
  new ResizeObserver(() => container.clientWidth && map.invalidateSize()).observe(container);

  const quakeLayer = L.layerGroup().addTo(map);
  const areaLayer = L.layerGroup().addTo(map);
  const latestLayer = L.layerGroup().addTo(map);
  const markers = new Map();
  let selected = null;
  let latestId = null; // keeps the regular white border: the ring already marks it
  let faultLayer = null;
  let faultsDimmed = false;
  const faultOpacity = () => (faultsDimmed ? 0.28 : 0.75);
  let faultsWanted = false;
  let faultRequest = null;
  let layerRequest = null;

  const style = (quake, isSelected) => ({
    radius: radiusFor(quake.mag),
    fillColor: depthColors()[depthClass(quake.depth)],
    fillOpacity: 0.85,
    color: isSelected && quake.id !== latestId ? cssVar('--ink') : cssVar('--surface'),
    weight: isSelected && quake.id !== latestId ? 3 : 1.5,
  });

  /** Style changes on top of the normal dot, used to hide markers during a paused replay. */
  let look = {};
  /** Puts the chosen markers in the layer, in their drawing order. */
  function showMarkers(wanted, changes = {}) {
    look = changes;
    quakeLayer.clearLayers();
    for (const { marker, quake } of markers.values()) {
      if (!wanted(quake)) continue;
      marker.setStyle({ ...style(quake, quake.id === selected), ...look });
      quakeLayer.addLayer(marker);
    }
  }

  /** The fault dataset, read once and shared by the overlay and the slice view. */
  function faultData() {
    faultRequest ??= fetch(dataUrl('faults.geojson'))
      .then((res) => {
        if (!res.ok) throw new Error('Fault data is missing. Run "npm run faults" once, then restart.');
        return res.json();
      })
      .then((collection) => {
        nameSegments(collection.features);
        return collection;
      })
      .catch((err) => {
        faultRequest = null;
        throw err;
      });
    return faultRequest;
  }

  let plateRequest = null;
  function plateData() {
    plateRequest ??= fetch(dataUrl('plates.geojson'))
      .then((res) => {
        if (!res.ok) throw new Error('Plate data is missing. Run "npm run faults" once, then restart.');
        return res.json();
      })
      .catch((err) => {
        plateRequest = null;
        throw err;
      });
    return plateRequest;
  }

  let motionRequest = null;
  function motionData() {
    motionRequest ??= fetch(dataUrl('motion.json'))
      .then((res) => {
        if (!res.ok) throw new Error('Plate motion data is missing. Run "npm run faults" once, then restart.');
        return res.json();
      })
      .catch((err) => {
        motionRequest = null;
        throw err;
      });
    return motionRequest;
  }

  async function buildFaultLayer() {
    return L.geoJSON(await faultData(), {
      pane: 'faults',
      renderer: L.canvas({ pane: 'faults' }),
      interactive: false,
      style: () => ({ color: cssVar('--fault'), weight: 1.2, opacity: faultOpacity() }),
      attribution: 'Faults: GEM Global Active Faults (CC BY-SA 4.0)',
    });
  }

  onThemeChange(() => {
    setBasemap();
    faultLayer?.setStyle({ color: cssVar('--fault') });
    for (const [id, { marker, quake }] of markers) marker.setStyle({ ...style(quake, id === selected), ...look });
  });

  /** Traces as map coordinates, continuous across the date line. */
  const faultPaths = (area) => area.features.map((f) =>
    f.geometry.coordinates.map(([lon, lat]) => [lat, area.box.reference + ((((lon - area.box.reference + 540) % 360) + 360) % 360) - 180]));

  return {
    leaflet: map,
    faultData,
    dimFaults(on) {
      if (on === faultsDimmed) return;
      faultsDimmed = on;
      faultLayer?.setStyle({ opacity: faultOpacity() });
    },
    plateData,
    motionData,
    faultsVisible: () => faultsWanted,
    // Hooks for the replay overlay.
    container,
    radiusFor,
    project: (quake) => map.latLngToContainerPoint([quake.lat, quake.lon]),
    onMove: (callback) => map.on('move zoom viewreset resize', callback),
    /** Called when an earthquake card opens or closes, once it is in place. */
    onCard: (callback) => map.on('popupopen popupclose', () => requestAnimationFrame(callback)),
    /** Rings the newest quake among those shown (null removes the ring). */
    setLatest(quake) {
      latestLayer.clearLayers();
      latestId = quake?.id ?? null;
      if (!quake) return;
      const size = Math.round(radiusFor(quake.mag) * 2 + 18);
      L.marker([quake.lat, quake.lon], {
        icon: L.divIcon({ className: 'latest-ring', html: '<span></span>', iconSize: [size, size] }),
        interactive: false, keyboard: false, zIndexOffset: -1000,
      }).addTo(latestLayer);
    },
    setReplay(on) {
      map.closePopup();
      if (on) {
        latestLayer.remove();
        return quakeLayer.remove();
      }
      latestLayer.addTo(map);
      showMarkers(() => true);
      quakeLayer.addTo(map);
    },
    /**
     * A paused replay: the replay picture stays, with invisible markers over the quakes in it,
     * so they can be tapped. null goes back to playing, where nothing can be tapped.
     */
    setPaused(shown) {
      map.closePopup();
      if (!shown) return quakeLayer.remove();
      showMarkers((quake) => shown.has(quake.id), { opacity: 0, fillOpacity: 0 });
      quakeLayer.addTo(map);
    },
    setQuakes(quakes) {
      const popupWasOpen = markers.get(selected)?.marker.isPopupOpen();
      quakeLayer.clearLayers();
      markers.clear();
      // Largest first, so small events stay clickable on top.
      for (const quake of [...quakes].sort((a, b) => (b.mag ?? 0) - (a.mag ?? 0))) {
        // Clicks on a quake should not also pick the fault under it.
        const marker = L.circleMarker([quake.lat, quake.lon], { ...style(quake, quake.id === selected), bubblingMouseEvents: false })
          .bindPopup(() => quakeCard(quake, context()), { maxWidth: 280, autoPanPadding: [12, 12] })
          .on('click', () => onSelect(quake.id, 'map'));
        marker.addTo(quakeLayer);
        markers.set(quake.id, { marker, quake });
      }
      if (popupWasOpen) markers.get(selected)?.marker.openPopup();
    },
    select(id, { focus = false } = {}) {
      const previous = markers.get(selected);
      if (previous) previous.marker.setStyle({ ...style(previous.quake, false), ...look });
      selected = id;
      const next = markers.get(id);
      if (!next) return map.closePopup();
      next.marker.setStyle({ ...style(next.quake, true), ...look }).setRadius(radiusFor(next.quake.mag));
      next.marker.bringToFront();
      if (focus) {
        // Without animation, so the card can then move the map to fit itself.
        map.setView(next.marker.getLatLng(), Math.max(map.getZoom(), 5), { animate: false });
        next.marker.openPopup();
      }
    },
    setArea(area) {
      areaLayer.clearLayers();
      if (!area) return;
      if (area.features) {
        // A wide pale band under the fault lines marks the chosen system.
        L.polyline(faultPaths(area), { color: cssVar('--accent'), weight: 9, opacity: 0.45, interactive: false }).addTo(areaLayer);
        L.polyline(faultPaths(area), { color: cssVar('--fault'), weight: 2.5, interactive: false }).addTo(areaLayer);
        return;
      }
      L.circle([area.lat, area.lon], {
        radius: area.radiusKm * 1000, color: cssVar('--ink'), weight: 1, fillOpacity: 0.03, interactive: false,
      }).addTo(areaLayer);
      L.marker([area.lat, area.lon], {
        icon: L.divIcon({ className: 'center-pin', iconSize: [12, 12] }), title: area.label,
      }).addTo(areaLayer);
    },
    /** Zoom to the postal code circle, or show the world. */
    frame(area) {
      if (area?.features) map.fitBounds(L.latLngBounds(faultPaths(area).flat()), { padding: [30, 30], maxZoom: 9 });
      else if (area) map.fitBounds(L.latLng(area.lat, area.lon).toBounds(area.radiusKm * 2000), { padding: [20, 20] });
      else if (container.clientWidth < 760) {
        // A narrow screen shows part of the world: start near the longitude of the local time zone.
        map.setView([25, -new Date().getTimezoneOffset() / 4], 2);
      } else map.setView([20, 0], 2);
    },
    async showFaults(show) {
      faultsWanted = show;
      if (!show) return faultLayer?.remove();
      layerRequest ??= buildFaultLayer().catch((err) => {
        layerRequest = null;
        throw err;
      });
      faultLayer = await layerRequest;
      if (faultsWanted) faultLayer.setStyle({ opacity: faultOpacity() }).addTo(map);
    },
    resize: () => map.invalidateSize(),
  };
}
