const { BrowserWindow, protocol, net, shell, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Only these folders are reachable from the page, under app://bundle/<prefix>/...
const ROOTS = {
  src: path.join(__dirname, 'src'),
  data: path.join(__dirname, 'data'),
  leaflet: path.join(__dirname, 'node_modules', 'leaflet', 'dist'),
};

// Must run before the app is ready.
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function handleProtocol() {
  protocol.handle('app', async (request) => {
    const [prefix, ...rest] = decodeURIComponent(new URL(request.url).pathname).slice(1).split('/');
    const root = Object.hasOwn(ROOTS, prefix) ? ROOTS[prefix] : null;
    const file = root && path.join(root, ...rest);
    if (!file || !file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
    try {
      return await net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  // Copying a share link is the only permission the app grants.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));
}

function createWindow(options = {}) {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Quake Deck',
    icon: path.join(__dirname, 'src', 'icons', 'icon.ico'),
    autoHideMenuBar: true,
    ...options,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Links open in the system browser, and only to the data sources.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const allowed = ['https://earthquake.usgs.gov/', 'https://github.com/GEMScienceTools/', 'https://github.com/fraxen/', 'https://www.tsunami.gov/'];
    if (allowed.some((start) => url.startsWith(start))) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadURL('app://bundle/src/index.html');
  return win;
}

module.exports = { registerScheme, handleProtocol, createWindow };
