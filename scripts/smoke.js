// End-to-end check against the live services. Saves screenshots to SMOKE_OUT (default: dist/smoke).
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { registerScheme, handleProtocol, createWindow } = require('../app-window');

registerScheme();
// Keep animating even when other windows cover the test window.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const out = process.env.SMOKE_OUT || path.join(__dirname, '..', 'dist', 'smoke');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];

app.whenReady().then(async () => {
  handleProtocol();
  fs.mkdirSync(out, { recursive: true });
  // The test window ignores the mouse and keyboard so stray input cannot change the results.
  const win = createWindow({ show: true, focusable: false, title: 'Quake Deck (automated test)' });
  win.setIgnoreMouseEvents(true);
  win.webContents.setBackgroundThrottling(false);
  setTimeout(() => {
    console.log('PROBLEMS:\nTimed out.');
    app.exit(1);
  }, 11 * 60e3);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') problems.push(event.message);
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  const settle = async () => {
    await sleep(500);
    for (let i = 0; i < 120 && (await run(`document.body.classList.contains('loading')`)); i++) await sleep(500);
    await sleep(3000);
  };
  const snap = async (name) => {
    await sleep(400); // let the latest changes paint
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    const info = await run(`({ count: document.getElementById('count').textContent,
      summary: document.getElementById('summary').textContent, status: document.getElementById('status').textContent })`);
    console.log(name, JSON.stringify(info));
  };
  const click = (selector) => run(`document.querySelector('${selector}').click()`);

  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    // Forget what an earlier run saved, then start the page again.
    // The depth checks use the expert view; the simple view is checked separately.
    await run(`localStorage.clear(); localStorage.setItem('quakeDeck.details', 'true')`);
    const reloaded = new Promise((r) => win.webContents.once('did-finish-load', r));
    win.webContents.reload();
    await reloaded;
    await settle();
    await snap('1-map-today');
    await click('#faults');
    await click('.quake');
    await sleep(5000);
    await snap('2-map-faults-selected');
    await click('[data-view="chart"]');
    await sleep(1000);
    await run(`document.querySelector('#chart canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))`);
    await snap('3-timeline-24h');
    await click('[data-view="map"]');
    await run(`document.getElementById('postal').value = '90210'; document.querySelector('.primary').click()`);
    await settle();
    await snap('4-map-postal');
    await run(`const p = document.getElementById('preset'); p.value = '30d'; p.dispatchEvent(new Event('change', { bubbles: true }))`);
    await settle();
    await click('[data-view="chart"]');
    await sleep(1000);
    await snap('5-timeline-postal-30d');
    await run(`document.getElementById('postal').value = '00000'; document.querySelector('.primary').click()`);
    await settle();
    await snap('6-bad-postal');
    // Search from the timeline, then check the map frames the new area, in dark mode.
    await click('#dark');
    await sleep(1000);
    const theme = () => run(`({ saved: localStorage.getItem('theme'), page: getComputedStyle(document.body).backgroundColor })`);
    const darkTheme = await theme();
    if (darkTheme.saved !== 'dark' || darkTheme.page !== 'rgb(11, 11, 11)') problems.push('Dark mode toggle check failed');
    console.log('dark', JSON.stringify(darkTheme));
    await run(`document.getElementById('postal').value = '99501'; document.querySelector('.primary').click()`);
    await settle();
    await snap('7-dark-timeline');
    await click('[data-view="map"]');
    await sleep(5000);
    await snap('8-dark-map-reframed');
    // Chosen hours with the finish at "now", then a fixed finish, then manual refresh.
    await click('#dark');
    await sleep(1000);
    const lightTheme = await theme();
    if (lightTheme.saved !== 'light' || lightTheme.page === darkTheme.page) problems.push('Light mode toggle check failed');
    await run(`document.getElementById('postal').value = ''`);
    await run(`const q = document.getElementById('preset'); q.value = 'custom'; q.dispatchEvent(new Event('change', { bubbles: true }));
      const h = document.getElementById('start-hour'); h.value = '6'; h.dispatchEvent(new Event('change', { bubbles: true }));
      const d = new Date(); document.getElementById('start-date').value = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      document.querySelector('.primary').click()`);
    await settle();
    await click('[data-view="chart"]');
    await sleep(1000);
    await snap('9-hours-to-now');
    await run(`document.getElementById('end-now').click();
      const e = document.getElementById('end-hour'); e.value = '12'; e.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('.primary').click()`);
    await settle();
    await snap('10-hours-fixed-finish');
    await sleep(1500);
    await click('#refresh');
    await settle();
    await snap('11-after-refresh');
    // Replay: play, pause part way, scrub, run to the end, then stop.
    await click('[data-view="map"]');
    await run(`const r = document.getElementById('preset'); r.value = ''; r.dispatchEvent(new Event('change', { bubbles: true }))`);
    await settle();
    // Magnitude turns on when a value is entered, and off when it is cleared.
    const total = () => run(`parseInt(document.getElementById('count').textContent.replace(/,/g, ''), 10)`);
    const search = async (minimum) => {
      await run(`document.getElementById('mag-min').value = '${minimum}'; document.querySelector('.primary').click()`);
      await settle();
      return total();
    };
    const all = await total();
    const strong = await search('4');
    const cleared = await search('');
    console.log('magnitude', JSON.stringify({ all, strong, cleared }));
    if (!(strong < all && cleared >= all)) problems.push('Magnitude filter check failed');
    const replay = () => run(`({ button: document.getElementById('play').textContent, scrub: +document.getElementById('scrub').value,
      clock: document.querySelector('.replay-clock').innerText, hidden: document.querySelector('.replay').hidden,
      rate: document.getElementById('rate').textContent })`);
    const expect = (ok, what) => ok || problems.push(`Replay check failed: ${what}`);
    await click('#play');
    await sleep(6000);
    const playing = await replay();
    console.log('playing', JSON.stringify(playing));
    expect(playing.scrub > 0 && playing.scrub < 10000 && !playing.hidden, 'clock advances');
    await snap('12-replay-playing');
    await click('#play');
    const paused = await replay();
    await sleep(1000);
    expect((await replay()).scrub === paused.scrub, 'pause holds position');
    await run(`const s = document.getElementById('scrub'); s.value = 9000; s.dispatchEvent(new Event('input'))`);
    expect((await replay()).scrub === 9000, 'slider moves to the chosen position');
    await snap('13-replay-scrubbed');
    await click('#play');
    await sleep(6000);
    const ended = await replay();
    console.log('ended', JSON.stringify(ended));
    expect(ended.scrub === 10000 && ended.button.includes('Play'), 'stops at the end');
    await click('#stop');
    expect((await replay()).hidden, 'stop restores the map');
    await click('.quake');
    await sleep(1000);
    await click('#play');
    await click('.quake:nth-of-type(1)');
    expect((await replay()).hidden, 'list selection ends replay');

    // Depth view: pick part of a fault, switch directions, and replay into it.
    const panel = () => run(`({ hidden: document.getElementById('section').hidden, title: document.getElementById('section-title').textContent,
      note: document.getElementById('section-note').textContent })`);
    const pick = async (name) => {
      await run(`import('./js/app.mjs').then((m) => m.testHooks.focusFault(${JSON.stringify(name)}))`);
      await sleep(2500);
      const point = await run(`(() => { const b = document.getElementById('map').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ['mousedown', 'mouseup', 'click']) {
        await run(`document.querySelector('#map').dispatchEvent(new MouseEvent('${type}', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }))`);
      }
      // Without Underground View pressed, the click opens a fault card; its button opens the view.
      await sleep(1000);
      await run(`document.querySelector('.leaflet-popup .popup-actions button')?.click()`);
      await sleep(13000);
      const shown = await panel();
      console.log(name, JSON.stringify(shown));
      expect(!shown.hidden && shown.title.startsWith(name), `clicking ${name} opens its depth view`);
    };
    await run(`const t = document.getElementById('preset'); t.value = '30d'; t.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('postal').value = '90210'; document.querySelector('.primary').click()`);
    await settle();
    await click('#depth-view');
    await pick('San Andreas (Parkfield)');
    await snap('14-across-vertical');
    // The simple view: plain words, no fault checkboxes.
    await click('#section-details');
    await sleep(1000);
    const plain = await run(`({ note: document.getElementById('section-note').textContent, boxes: document.querySelectorAll('#section-cards input').length,
      heading: document.querySelector('.cards-title').textContent })`);
    console.log('simple', JSON.stringify(plain));
    expect(plain.boxes > 0 && plain.heading === 'Faults' && /in this picture/.test(plain.note), 'simple view uses plain words');
    // Reading about another fault opens only that one and points it out in the picture.
    const unfocused = await run(`document.querySelector('#section-plot .stack:not([hidden]) canvas').toDataURL()`);
    const others = await run(`document.querySelectorAll('#section-cards .fault-card').length`);
    if (others > 1) {
      await run(`document.querySelectorAll('#section-cards summary')[1].click()`);
      await sleep(500);
      expect((await run(`document.querySelectorAll('#section-cards details[open]').length`)) === 1, 'one fault open at a time');
      expect((await run(`document.querySelector('#section-plot .stack:not([hidden]) canvas').toDataURL()`)) !== unfocused, 'the open fault is highlighted');
      await snap('43-simple-other-fault');
    }
    console.log('simple faults', others);
    await snap('41-simple-2d');
    await click('[data-view-fault="3d"]');
    await sleep(14000);
    await snap('42-simple-3d');
    await click('[data-view-fault="across"]');
    await sleep(3000);
    await click('#section-details');
    await sleep(1000);
    // Replay drives both pictures.
    const picture = () => run(`document.querySelector('#section-plot .stack:not([hidden]) canvas').toDataURL()`);
    const still = await picture();
    await run(`const u = document.getElementById('scrub'); u.value = 500; u.dispatchEvent(new Event('input'))`);
    await sleep(500);
    const early = await picture();
    await click('#play');
    await sleep(9000);
    await snap('16-replay-both');
    expect(early !== still && (await picture()) !== early, 'replay animates the depth view');
    await click('#stop');
    await sleep(500);
    expect((await picture()) === still, 'stop restores the depth view');
    // The Underground View button turns the view off again, and quake dots take clicks afterwards.
    const dots = () => run(`({ hidden: document.getElementById('section').hidden, pressed: document.getElementById('depth-view').getAttribute('aria-pressed'),
      clicks: getComputedStyle(document.querySelector('#map .leaflet-overlay-pane canvas')).pointerEvents })`);
    const closed = (state) => state.hidden && state.pressed === 'false' && state.clicks !== 'none';
    await click('#depth-view');
    await sleep(500);
    expect(closed(await dots()), 'the Underground View button closes the view');
    // Waiting for a pick, then pressing it again, also restores the dots.
    await click('#depth-view');
    await click('#depth-view');
    expect(closed(await dots()), 'cancelling a pick restores the dots');
    await click('#depth-view');
    await pick('San Andreas (Parkfield)');
    await click('#section-close');
    expect(closed(await dots()), 'Close restores the dots');
    await pick('Mount Diablo Thrust');
    await snap('17-across-dipping');
    await click('#section-close');
    await pick('San Andreas (San Gorgonio Pass-Garnet HIll)');
    await snap('19-plates-dipping');
    // Sweep the picture until each movement symbol and arrow has shown its explanation.
    const seenHelp = await run(`(() => { const c = document.querySelector('#section-plot .stack:not([hidden]) canvas'); const b = c.getBoundingClientRect();
      const found = new Map();
      for (let y = 0; y < b.height; y += 5) for (let x = 0; x < b.width; x += 5) {
        c.dispatchEvent(new PointerEvent('pointermove', { clientX: b.x + x, clientY: b.y + y, bubbles: true }));
        const tip = c.parentElement.querySelector('.tooltip');
        const title = tip.hidden ? '' : tip.querySelector('strong').textContent;
        if (/Toward|Away|Moves/.test(title) && !found.has(title)) found.set(title, { x: b.x + x, y: b.y + y });
      }
      const first = [...found.values()][0];
      if (first) c.dispatchEvent(new PointerEvent('pointermove', { clientX: first.x, clientY: first.y, bubbles: true }));
      return [...found.keys()]; })()`);
    console.log('symbol help', JSON.stringify(seenHelp));
    expect(seenHelp.length === 4, 'movement symbols explain themselves');
    await snap('36-symbol-hover');
    // Zoom and drag the depth picture, then drag the stretch handles on the map.
    const text = () => run(`document.getElementById('section-title').textContent + ' | ' + document.getElementById('section-note').textContent`);
    const home = await text();
    await run(`(() => { const c = document.querySelector('#section-plot .stack:not([hidden]) canvas'); const b = c.getBoundingClientRect();
      for (let i = 0; i < 4; i++) c.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, cancelable: true })); })()`);
    await sleep(12000);
    const wide = await text();
    console.log('zoomed out', wide);
    expect(wide !== home, 'zooming out widens the view');
    await snap('20-zoomed-out');
    const before = await picture();
    await run(`(() => { const c = document.querySelector('#section-plot .stack:not([hidden]) canvas'); const b = c.getBoundingClientRect();
      const send = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: b.x + x, clientY: b.y + y, bubbles: true }));
      send('pointerdown', 300, 200); send('pointermove', 460, 150); send('pointerup', 460, 150); })()`);
    await sleep(8000);
    expect((await picture()) !== before, 'dragging pans the view');
    await snap('21-panned');
    await click('#section-plot .stack:not([hidden]) .zoom button:last-child');
    await sleep(2000);
    console.log('reset', await text());
    const drag = (index, dx, dy) => run(`(async () => { const m = document.querySelectorAll('.handle')[${index}]; const b = m.getBoundingClientRect();
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      const send = (node, type, cx, cy) => node.dispatchEvent(new MouseEvent(type, { button: 0, buttons: 1, clientX: cx, clientY: cy, bubbles: true }));
      send(m, 'mousedown', x, y);
      for (let k = 1; k <= 4; k++) { send(document.body, 'mousemove', x + ${dx} * k / 4, y + ${dy} * k / 4); await new Promise((r) => setTimeout(r, 60)); }
      send(document.body, 'mouseup', x + ${dx}, y + ${dy}); })()`);
    await sleep(1500); // let the map finish framing the fault
    const titleBefore = await text();
    const stretchMiddle = () => run(`import('./js/app.mjs').then((m) => m.testHooks.screenPoint(JSON.parse(document.getElementById('map').dataset.stretchMiddle)))`);
    // Pull one end toward the middle, whichever way the trace runs.
    const centre = await stretchMiddle();
    const inward = await run(`(() => { const e = document.querySelector('.handle.end').getBoundingClientRect(); return { x: Math.round((${centre.x} - e.x) * 0.5), y: Math.round((${centre.y} - e.y) * 0.5) }; })()`);
    await drag(1, inward.x, inward.y);
    await sleep(3000);
    const shorter = await text();
    console.log('end handle', shorter);
    expect(shorter.split('|')[0] !== titleBefore.split('|')[0], 'dragging an end handle resizes the stretch');
    const was = await stretchMiddle();
    const view = () => run(`document.querySelector('#map .leaflet-map-pane').style.transform`);
    const mapBefore = await view();
    await run(`(async () => { const node = document.querySelector('#map');
      const send = (target, type, x, y) => target.dispatchEvent(new MouseEvent(type, { button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true }));
      { const at = document.elementFromPoint(${was.x}, ${was.y}); at.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, button: 0, clientX: ${was.x}, clientY: ${was.y}, bubbles: true })); }
      for (let k = 1; k <= 4; k++) { document.body.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: ${was.x} + 12 * k, clientY: ${was.y} + 5 * k, bubbles: true })); await new Promise((r) => setTimeout(r, 60)); }
      document.body.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: ${was.x} + 48, clientY: ${was.y} + 20, bubbles: true })); send(node, 'click', ${was.x} + 48, ${was.y} + 20); })()`);
    await sleep(3000);
    const now = await stretchMiddle();
    console.log('slide', JSON.stringify({ was, now }), await text());
    expect(Math.hypot(now.x - was.x, now.y - was.y) > 8, 'dragging the line slides the stretch');
    expect((await view()) === mapBefore, 'the map stays put while sliding');
    expect((await run(`document.querySelectorAll('.handle').length`)) === 2, 'two handles');
    expect((await run(`document.querySelector('.fault-label')?.textContent ?? ''`)).includes('San Andreas'), 'selected fault is labeled');
    await snap('22-handles');
    await click('[data-view-fault="3d"]');
    await sleep(14000);
    expect((await run(`document.querySelectorAll('[data-view-fault]').length`)) === 2, 'only 2D and 3D are offered');
    console.log('3d', await text());
    await snap('24-block');
    // Plates only appear once the block is zoomed out past the fault.
    const arrowsNow = () => run(`document.querySelector('#section-plot .stack:not([hidden]) canvas').dataset.plateArrows`);
    for (let i = 0; i < 3 && JSON.parse(await arrowsNow()).length !== 2; i++) {
      await click('#block-out');
      await sleep(8000);
    }
    const arrows = await arrowsNow();
    console.log('plate arrows', arrows);
    const pacific = JSON.parse(arrows).find(([name]) => name === 'Pacific');
    expect(JSON.parse(arrows).length === 2 && pacific && pacific[1] > 290 && pacific[1] < 345, 'Pacific plate arrow points northwest');
    // The cursor turns into a pointer over a fault and back away from one.
    const hoverAt = async (code) => {
      const point = await run(code);
      await run(`document.querySelector('#map').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }))`);
      await sleep(400);
      return run(`({ on: document.getElementById('map').classList.contains('over-fault'), cursor: getComputedStyle(document.getElementById('map')).cursor, stretch: document.getElementById('map').classList.contains('over-stretch') })`);
    };
    const over = await hoverAt(`import('./js/app.mjs').then((m) => m.testHooks.screenPoint(JSON.parse(document.getElementById('map').dataset.stretchMiddle)))`);
    const away = await hoverAt(`(() => { const b = document.getElementById('map').getBoundingClientRect(); return { x: b.x + 4, y: b.y + b.height - 30 }; })()`);
    console.log('cursor', JSON.stringify({ over, away }));
    expect(over.stretch && over.cursor === 'grab', 'grab cursor over the selected stretch');
    expect(!away.on && !away.stretch, 'normal cursor away from faults');
    const turned = await picture();
    await run(`(() => { const c = document.querySelector('#section-plot .stack:not([hidden]) canvas'); const b = c.getBoundingClientRect();
      const send = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: b.x + x, clientY: b.y + y, bubbles: true }));
      send('pointerdown', 200, 150); send('pointermove', 420, 190); send('pointerup', 420, 190); })()`);
    await sleep(800);
    expect((await picture()) !== turned, 'dragging rotates the 3D view');
    // Navigation: move with a right drag, keys and scrolling; zoom; centre; set views; reset.
    const block = "document.querySelector('#section-plot .stack:not([hidden]) canvas')";
    const cameraNow = async () => JSON.parse(await run(`${block}.dataset.camera`));
    const press = (label) => run(`[...document.querySelectorAll('.nav3d button')].find((b) => b.textContent === '${label}').click()`);
    const wheel = (options) => run(`(() => { const c = ${block}; const b = c.getBoundingClientRect();
      c.dispatchEvent(new WheelEvent('wheel', Object.assign({ cancelable: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }, ${JSON.stringify(options)}))); })()`);
    const key = (name, shift) => run(`${block}.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', shiftKey: ${Boolean(shift)} }))`);
    await key('Home');
    await sleep(700);
    const start = await cameraNow();
    await run(`(() => { const c = ${block}; const b = c.getBoundingClientRect();
      const send = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 2, clientX: b.x + x, clientY: b.y + y, bubbles: true }));
      send('pointerdown', 200, 150); send('pointermove', 290, 110); send('pointerup', 290, 110); })()`);
    const dragged = await cameraNow();
    expect(Math.abs(dragged.x - start.x - 90) < 1 && Math.abs(dragged.y - start.y + 40) < 1 && dragged.yaw === start.yaw, 'right drag moves');
    await key('ArrowLeft');
    await key('ArrowUp');
    const keyed = await cameraNow();
    expect(keyed.x > dragged.x && keyed.y > dragged.y, 'arrow keys move');
    await wheel({ deltaY: -200 });
    expect((await cameraNow()).zoom > keyed.zoom, 'scroll zooms');
    await wheel({ deltaY: 100, shiftKey: true });
    const sideways = await cameraNow();
    await press('Move');
    await wheel({ deltaY: 100 });
    const scrolled = await cameraNow();
    expect(scrolled.y < sideways.y && scrolled.zoom === sideways.zoom, 'in Move mode scrolling goes up and down');
    await snap('37-block-moved');
    await press('Rotate');
    await press('Top');
    await sleep(700);
    expect((await cameraNow()).pitch === 90, 'top view');
    await snap('38-block-top');
    await press('Side');
    await sleep(700);
    expect((await cameraNow()).pitch === 0, 'side view');
    await snap('39-block-side');
    await key('Home');
    await sleep(700);
    await run(`(() => { const c = ${block}; const b = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('dblclick', { clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 })); })()`);
    await sleep(700);
    const focused = await cameraNow();
    console.log('camera', JSON.stringify({ start, focused }));
    expect(Math.abs(focused.x) < 1 && Math.abs(focused.y) < 1 && focused.zoom > start.zoom, 'double-click centres on a point');
    await snap('40-block-focused');
    await key('Home');
    await sleep(700);
    expect(Math.abs((await cameraNow()).zoom - start.zoom) < 0.01, 'Home resets');
    await snap('25-block-rotated');
    const still3d = await picture();
    await run(`const v = document.getElementById('scrub'); v.value = 500; v.dispatchEvent(new Event('input'))`);
    await sleep(500);
    expect((await picture()) !== still3d, 'replay drives the 3D view');
    await click('#stop');
    // Fault checkboxes, in both pictures.
    for (const kind of ['3d', 'across']) {
      await click(`[data-view-fault="${kind}"]`);
      await sleep(14000);
      const boxes = `document.querySelectorAll('#section-cards input[type="checkbox"]')`;
      expect((await run(`${boxes}.length`)) > 2, `${kind}: faults have checkboxes`);
      const everything = await picture();
      await run(`${boxes}[0].click()`);
      await sleep(500);
      const withoutSelected = await picture();
      expect(withoutSelected !== everything, `${kind}: selected fault can be hidden`);
      await run(`document.querySelector('.fault-all input').click()`);
      await sleep(500);
      expect((await picture()) !== withoutSelected, `${kind}: other faults can be hidden`);
      await snap(`30-faults-hidden-${kind}`);
      await run(`${boxes}[0].click(); document.querySelector('.fault-all input').click()`);
      await sleep(500);
      const again = await picture();
      expect(kind === '3d' ? again !== withoutSelected : again === everything, `${kind}: showing them again restores the picture`);
      await snap(`31-faults-shown-${kind}`);
    }
    await click('[data-view-fault="3d"]');
    await sleep(3000);
    // Drag the bar between the map and the depth view, then reset it.
    const heights = () => run(`({ map: document.getElementById('map').offsetHeight, panel: document.getElementById('section').offsetHeight })`);
    const resize = (dy) => run(`(() => { const h = document.getElementById('section-resize'); const b = h.getBoundingClientRect();
      const send = (type, y) => h.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: b.x + 100, clientY: y, bubbles: true }));
      send('pointerdown', b.y + 5); send('pointermove', b.y + 5 + ${dy}); send('pointerup', b.y + 5 + ${dy}); })()`);
    const initial = await heights();
    await resize(-120);
    await sleep(800);
    const taller = await heights();
    await snap('28-panel-taller');
    await resize(2000);
    await sleep(800);
    const smallest = await heights();
    await snap('29-panel-smallest');
    await resize(-2000);
    await sleep(800);
    const largest = await heights();
    await run(`document.getElementById('section-resize').dispatchEvent(new MouseEvent('dblclick'))`);
    await sleep(800);
    const restored = await heights();
    console.log('resize', JSON.stringify({ initial, taller, smallest, largest, restored }));
    expect(taller.panel > initial.panel + 40 && taller.map < initial.map, 'dragging up grows the depth view');
    expect(smallest.panel >= 308 && smallest.panel < initial.panel, 'depth view stops at its minimum');
    expect(largest.map >= 98 && largest.map < taller.map + 3, 'map keeps its minimum');
    expect(Math.abs(restored.panel - initial.panel) < 3, 'double-click resets');
    await click('#list-toggle');
    await sleep(1500);
    expect((await run(`document.querySelector('aside').getBoundingClientRect().width`)) < 60, 'list collapses');
    await snap('26-list-collapsed');
    await click('#dark');
    await sleep(1500);
    await snap('27-block-dark');
    await click('#dark');
    await click('#list-toggle');
    expect((await run(`document.querySelector('aside').getBoundingClientRect().width`)) > 300, 'list expands');
    await click('[data-view-fault="across"]');
    await sleep(1000);
    await click('#dark');
    await click('#section-close');
    // A plate boundary that dips: the Japan subduction zone, searched worldwide.
    await run(`document.getElementById('postal').value = ''; document.getElementById('mag-min').value = '2.5'; document.querySelector('.primary').click()`);
    await settle();
    await run(`(async () => { const data = await (await fetch('app://bundle/data/faults.geojson')).json();
      const near = data.features.filter((f) => f.properties.slip_type === 'Subduction_Thrust' && f.properties.average_dip && f.properties.dip_dir)
        .find((f) => { const [lon, lat] = f.geometry.coordinates[0]; return lon > 125 && lon < 160 && lat > -10 && lat < 55; }) ?? data.features.find((f) => f.properties.slip_type === 'Subduction_Thrust');
      const c = near.geometry.coordinates; const i = Math.max(1, Math.floor(c.length / 2));
      const { testHooks } = await import('./js/app.mjs'); testHooks.center([(c[i][1] + c[i - 1][1]) / 2, (c[i][0] + c[i - 1][0]) / 2]); })()`);
    await sleep(3000);
    const middle = await run(`(() => { const b = document.getElementById('map').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    for (const type of ['mousedown', 'mouseup', 'click']) {
      await run(`document.querySelector('#map').dispatchEvent(new MouseEvent('${type}', { bubbles: true, clientX: ${middle.x}, clientY: ${middle.y} }))`);
    }
    await sleep(15000);
    console.log('subduction', JSON.stringify(await panel()));
    await snap('18-plates-dark');
    await click('#dark');
    // Major fault dropdown: Cascadia, then one that crosses the date line.
    await click('#section-close');
    await run(`document.getElementById('mag-min').value = ''; const w = document.getElementById('preset'); w.value = '30d'`);
    for (const [name, id] of [['32-san-andreas', 'san-andreas'], ['33-cascadia', 'cascadia'], ['34-aleutian', 'aleutian'], ['35-north-anatolian', 'north-anatolian']]) {
      await run(`{ const m = document.getElementById('major'); m.value = '${id}'; m.dispatchEvent(new Event('change', { bubbles: true })); }`);
      await settle();
      await snap(name);
      const found = await run(`({ status: document.getElementById('status').textContent, rows: document.querySelectorAll('.quake').length })`);
      // USGS records few small quakes in some regions, so an empty result can be genuine there.
      expect(found.status.includes('of the') && (found.rows > 0 || id === 'north-anatolian'), `fault search for ${id}`);
    }
    await run(`{ const p = document.getElementById('postal'); p.value = '90210'; p.dispatchEvent(new Event('change', { bubbles: true })); }`);
    expect((await run(`document.getElementById('major').value`)) === '', 'a postal code replaces the major fault');
    await click('[data-view="chart"]');
    expect((await panel()).hidden, 'depth view hides on the timeline');
  } catch (err) {
    problems.push(String(err));
  }
  console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'No console errors or warnings.');
  app.exit(problems.length ? 1 : 0);
});
