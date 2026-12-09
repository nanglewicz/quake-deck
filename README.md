# Quake Deck

A list, map and timeline of USGS earthquake data, as a website and a desktop app.

**Website:** https://nanglewicz.github.io/quake-deck/ (published automatically from `main`).

**Use my location** (website only) searches around you. **Click a quake** for a plain-language description and a **Share** button.

**What's happening here:** after a postal code or location search, a card summarizes recent activity within 25 miles (40 km), including USGS's aftershock forecast when one is current.

**Home location:** enter a postal code and distance, then choose **Set as home**. Quake Deck opens there from then on. No account is used; it is saved on that device only.

## Run

```
npm install
npm run faults   # one-time download of the fault line data (about 10 MB)
npm start
```

`npm run dist` builds `dist/Quake Deck-win32-x64/Quake Deck.exe`.

## Website

`npm run web` builds the website into `dist-web/`, and `npm run serve` shows it at
http://localhost:8080/. It works in desktop and phone browsers and needs no server code.

## Filters

A filter is active once you enter something for it. Clear it to switch it off. The time
range applies as soon as you pick it; typed values apply when you press Search or Enter.

| Filter | Empty or default | Filled in |
|---|---|---|
| Postal code | Worldwide | Events within a radius of the postal code |
| Major fault | Not used | Events within a distance of a well-known fault system. Replaces the postal code |
| Magnitude | All magnitudes | Minimum and/or maximum |
| Time | Map: today since local midnight. Timeline: past 24 hours | The chosen range, on both views |

All times are shown in your computer's local time zone.
"Choose hours" sets a start and finish date and hour. The finish follows the
current time while "Now" is checked.

Fault lines are a map overlay. Refresh repeats the last search immediately, and
Auto-refresh does so every minute.

## Dark mode

The app follows the Windows theme until you use the Dark mode toggle, then remembers your choice.

## Replay

On the Map tab, Play steps through the selected time range. Earthquakes appear in order with
their true relative spacing, then fade. Quakes above M3.7 get a label that fades out. Pick how long the whole range takes (or real
time), drag the slider to scrub, and press Stop to return to the normal map. Auto-refresh
waits while a replay is open.

## Underground View

On the Map tab, press Underground View (or turn Fault lines on), then click the part of a fault you
want to look beneath.

- **2D** cuts the ground across the fault, with the fault in the centre, neighbouring faults
  as thin lines and quakes placed by their distance from it. Where plate outlines show a
  boundary, the two plates are shaded differently.
- **3D** navigation: drag to rotate; right-drag, Shift-drag or arrow keys to move; scroll or
  pinch to zoom at the pointer; double-click to centre on a quake or point. **Move** makes
  dragging and scrolling pan instead. **Center** moves to the latest earthquake.
- **3D** opens on a block of ground sized to the fault: as deep as the fault and the deepest nearby
  quake (plus a margin), and no plates. The chosen fault is a solid violet plane with a thick crack on the ground
  and its name. The two nearest faults are orange planes; every other fault is a faint line you can click to switch on.
  **Zoom out** and **Zoom in** (above the picture) step the block up to about 50 km, 150 km, then a whole plate scene
  (400 km wide, 250 km deep). As it gets bigger it shows each plate that covers at least a tenth of it as a 35 km crust
  layer in its own colour, the line where plates meet, and an arrow on each of the two plates that meet. The
  sinking plate appears once the block is deep enough to reach it, as one smooth teal slab clipped to the block and
  named for the plate that really sinks (for example Cascadia shows the Juan de Fuca (Gorda) plate). Vertical sets how
  much heights and depths are exaggerated.
- **Movement arrows** follow the science of earthquake cycles (Reid's elastic rebound; the Savage and Burford model of a locked fault above a deep creeping zone). Soft rock below the locked part flows steadily, so it has many equal arrows. Hard rock far from the fault moves at the same speed, but rock beside it is held back by friction, so its arrows shorten toward the fault, as (2/pi)*atan(distance/locking depth). During a replay, quakes near the fault let those arrows lengthen: the rock catches up. Arrows show direction and relative size, not true speed.
- **Plate boundaries**: while Underground View is on, the plate outlines are drawn as red dashed lines. Click one to
  open the 3D view at plate scale, centred on that boundary and looking across it.

Drag the bar above the panel to share the height between the map and the Underground View
(double-click it to reset). In 2D, scroll or use + and − to zoom, drag to pan, and press ⟲ to
reset; more ground loads as you move out. In 2D, hover over ⊙, ⊗ or the arrows to see what they mean. On the map, drag the highlighted
line to slide the stretch along the fault, or drag a dot at either end to resize it. Other
faults fade while one is selected. The earthquake list can be collapsed with the « button.

Each fault in the side panel has a checkbox that shows or hides it in the 2D and 3D
pictures; the one above the list switches all the other faults at once. The map is unaffected.

Fault terms such as Reverse and Dextral are explained in the panel beside the picture and on
the map label. The earthquake list can be collapsed with the « button.

Ground and water form one picture: elevation above sea level reads on the right axis (metres,
stretched), depth below it on the left axis (km). Replay animates the map and this view together.

Faults below ground are straight planes from the recorded dip, dip direction and quake zone
depths. Without a dip and direction only the surface position is drawn. A stretch cannot run
past the end of the clicked mapped segment. Plate outlines are coarse: a boundary within 30 km
of the selected fault is drawn along it. Run `npm run faults` again if your data folder is from
an earlier version.

## Data

- Earthquakes: [USGS FDSN Event API](https://earthquake.usgs.gov/fdsnws/event/1/), limited to 20,000 per search
- Postal codes: [Zippopotam.us](https://api.zippopotam.us). Canada, the UK and the Netherlands match on the leading part of the code
- More earthquakes: [EMSC](https://www.seismicportal.eu/fdsn-wsevent.html) (CC BY 4.0), merged with USGS; an EMSC event matching a USGS one (within a minute and 100 km) is dropped
- Plates sinking underground: [USGS Slab2](https://www.usgs.gov/data/slab2-comprehensive-subduction-zone-geometry-model) depth contours, shown on the map with **Fault lines** (marked as plates), in the 3D view and in earthquake cards
- U.S. fault history: [USGS Quaternary Fault and Fold Database](https://earthquake.usgs.gov/arcgis/rest/services/haz/Qfaults/MapServer) adds "Last moved…" to the card that opens when you click a fault line, which also has an **Underground View** button. `npm run faults` downloads both extra datasets; if that fails the app simply leaves them out
- Faults: [GEM Global Active Faults](https://github.com/GEMScienceTools/gem-global-active-faults), CC BY-SA 4.0
- Elevation and water depth: [NOAA NCEI DEM Global Mosaic](https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer)
- Tectonic plates: Bird (2003) PB2002, [GeoJSON by Hugo Ahlenius](https://github.com/fraxen/tectonicplates), ODC-By
- Plate velocities: the same Bird (2003) model, boundary steps
- Basemap: Esri light and dark gray canvas, subject to Esri's terms of use

An internet connection is required.

## Check

```
npm test         # logic tests
npm run smoke    # drives the app against the live services and saves screenshots to dist/smoke
```
