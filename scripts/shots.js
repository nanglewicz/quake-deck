// Screenshots for reviewing the Underground View: Walker Spring (fault view and plate view), Compton, and the Palos Verdes
// sequence (replay in the middle and at the end), each in light and dark, at desktop width and at 760 px.
// Needs the live services. Saves to SHOTS_OUT (default: dist/shots). Run with: npm run shots
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { registerScheme, handleProtocol, createWindow } = require('../app-window');

registerScheme();
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const out = process.env.SHOTS_OUT || path.join(__dirname, '..', 'dist', 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SIZES = [['desktop', 1300, 1000], ['phone760', 760, 1000]];

app.whenReady().then(async () => {
  handleProtocol();
  fs.mkdirSync(out, { recursive: true });
  const win = createWindow({ show: true, focusable: false, title: 'Quake Deck (screenshots)' });
  win.setIgnoreMouseEvents(true);
  win.webContents.setBackgroundThrottling(false);
  win.setMinimumSize(300, 400);
  const problems = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') problems.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code);
  const snap = async (name) => {
    await sleep(500);
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    console.log('saved', name);
  };
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)})?.click()`);
  const openFault = async (name) => {
    await click('#section-close');
    await run(`import('./js/app.mjs').then((m) => m.testHooks.focusFault(${JSON.stringify(name)}))`);
    await sleep(2500);
    const point = await run(`(() => { const b = document.getElementById('map').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    for (const type of ['mousedown', 'mouseup', 'click']) {
      await run(`document.querySelector('#map').dispatchEvent(new MouseEvent('${type}', { bubbles: true, clientX: ${point.x}, clientY: ${point.y} }))`);
    }
    await sleep(1200);
    await click('.leaflet-popup .popup-actions button');
    await sleep(2000);
    await click('[data-view-fault="3d"]');
    await sleep(9000);
  };
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await run('localStorage.clear()');
    await sleep(3000);
    // The Palos Verdes sequence: M5.0 near Manhattan Beach on 2026-11-28.
    await run(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
      set('postal', '90266'); set('radius', '30'); set('preset', 'custom'); set('start-date', '2026-11-27'); document.querySelector('.primary').click(); })()`);
    await sleep(9000);
    await click('#faults');
    await sleep(1500);
    for (const [size, w, h] of SIZES) {
      win.setSize(w, h);
      await sleep(1500);
      for (const theme of ['light', 'dark']) {
        const dark = await run(`document.getElementById('dark').checked`);
        if (dark !== (theme === 'dark')) await click('#dark');
        await sleep(800);
        const tag = `${size}-${theme}`;
        await openFault('Walker Spring 2011 CFM');
        await snap(`walker-fault-${tag}`);
        for (let i = 0; i < 3; i++) {
          await click('#block-out');
          await sleep(7000);
        }
        await snap(`walker-plate-${tag}`);
        await openFault('Palos Verdes');
        await run(`(() => { const s = document.getElementById('speed'); s.value = '15'; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('play').click(); })()`);
        await sleep(7500);
        await snap(`palos-verdes-mid-${tag}`);
        await sleep(9000);
        await snap(`palos-verdes-end-${tag}`);
        await click('#stop');
        await openFault('Compton');
        await run(`(() => { const s = document.getElementById('speed'); s.value = '15'; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('play').click(); })()`);
        await sleep(16000);
        await snap(`compton-end-${tag}`);
        await click('#stop');
      }
    }
  } catch (err) {
    problems.push(String(err));
  }
  console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'Screenshots saved, no console errors.');
  app.exit(problems.length ? 1 : 0);
});
