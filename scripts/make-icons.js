// Draws the app icon, a black circle with a white "qd", in every size needed: npm run icons.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const out = path.join(__dirname, '..', 'src', 'icons');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** Runs in the page. background fills the square for systems that crop or blacken transparency. */
function draw(size, background, scale) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size, size);
  }
  const radius = (size / 2) * scale;
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${radius * 1.12}px "Segoe UI", system-ui, sans-serif`;
  // Centered on the drawn shapes, since q descends and d ascends.
  const box = ctx.measureText('qd');
  const x = size / 2 - (box.actualBoundingBoxRight - box.actualBoundingBoxLeft) / 2;
  const y = size / 2 + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2;
  ctx.fillText('qd', x, y);
  return canvas.toDataURL('image/png').split(',')[1];
}

/** A Windows icon file holding one PNG per size. */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const png = async (size, background = null, scale = 1) =>
    Buffer.from(await win.webContents.executeJavaScript(`(${draw})(${size}, ${JSON.stringify(background)}, ${scale})`), 'base64');
  fs.mkdirSync(out, { recursive: true });
  const write = (name, data) => fs.writeFileSync(path.join(out, name), data);
  write('icon.ico', ico(await Promise.all(ICO_SIZES.map(async (size) => ({ size, png: await png(size) })))));
  write('icon-32.png', await png(32));
  write('icon-192.png', await png(192));
  write('icon-512.png', await png(512));
  // Phones trim these to their own shape, so the circle sits inside a white square.
  write('apple-touch-icon.png', await png(180, '#fff', 0.88));
  write('icon-maskable.png', await png(512, '#fff', 0.76));
  console.log(`Icons written to ${out}`);
  app.quit();
});
